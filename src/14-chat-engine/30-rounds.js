// 言 · 对话引擎 · 轮次：请模型开口、执行工具、交回结果的循环；思考回传、工具交回的图、重试与记账
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
// ---------- 一答的轮次循环：主答、旁注、帮手共用 ----------
// 请模型开口 → 有工具调用就记成步骤、执行、把结果交回 → 再开口，直到它不再调工具。写到一半断了稍候接着写（同一轮最多两回）；
// 一轮既没说话也没调工具不算收尾。
// 带收件口（inbox，即这一答的 job）的还收补言与后台帮手的回报：补言等落点停下这一轮递上；只剩等帮手时就收尾，回报到了另起一答。
// 每轮读完即记进 tally、扣进余墨；停了、断了也照记。整答收尾把汇总的耗墨写到消息上
function newTally() {
  return {
    storeScope: bootstrap.store,
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, cached_tokens: 0 },
    usageKnown: false,
    spent: 0,
    opened: false,
    // 最后一段话从哪起：断线接着写的那几轮不算新起，帮手的回报从这里截
    replyStart: 0,
    estimated: false
  };
}
// 用量两份相加；都没有记作 null
function usageSum(a, b) {
  if (!a || !b) return a || b || null;
  const sum = { ...a };
  for (const [key, value] of Object.entries(b)) sum[key] = Number(sum[key] || 0) + Number(value || 0);
  return sum;
}
// 工具调用的上游 id 不保证跨轮、跨对话或跨帮手唯一；审批表、行迹与候都需要本地唯一的 id。
// 每步分配本地 id，送回历史的 tool_calls 与 tool 消息始终使用同一份。
/**
 * @param {{ id?: string, name: string, arguments?: string }[]} calls
 * @param {Message|SubAgent} target
 * @param {string} [scope]
 * @returns {Step[]}
 */
function roundSteps(calls, target, scope) {
  const used = new Set((target.steps || []).map(step => step.id));
  return calls.map(call => {
    const base = `call_${uid().replace(/-/g, "")}`;
    let id = base;
    for (let n = 2; used.has(id); n += 1) id = `${base}_${n}`;
    used.add(id);
    return {
      id,
      name: call.name,
      arguments: call.arguments || "{}",
      status: "running",
      at: target.content.length,
      atSeq: nextStepAtSeq(target),
      rat: String(target.reasoning || "").length,
      ...(scope ? { scope } : {})
    };
  });
}
/**
 * @param {Message|SubAgent} target 写进哪里：主答、旁注的消息，或帮手
 * @param {Array<Record<string, any>>} history 送给接口的消息，就地追加
 * @param {{ profile: Profile, conversation: Conversation, host: Message, signal: AbortSignal, overrides: Record<string, any>,
 *   tally: ReturnType<typeof newTally>, scope?: string, kind?: UsageKind, inbox?: any, budget?: number, memory?: Map<string, string>,
 *   onFrame?: (() => void)|null, onStatus?: (label?: string) => void, afterRound?: () => Promise<string>,
 *   beforeEnd?: () => Promise<Record<string, any>|null> }} run
 *   host：步骤画在哪条消息上（帮手的步骤画在主答的差遣卡里）；scope：步骤记上属于哪名帮手；kind：墨记进用量簿的哪一类（帮手按 scope 认）；
 *   onStatus：网络重试这类状态；
 *   afterRound：一轮工具做完、要接在工具结果后让它知道的话（主答的图，见 19-intent/10-store.js 的 intentRound）；
 *   beforeEnd：模型说完要收尾时，递回一条消息即接着做，给 null 即收尾（主答的图，见 intentGate）
 */
let activeToolTurns = 0;
async function runRounds(target, history, run) {
  activeToolTurns += 1;
  try {
    return await runRoundsBody(target, history, run);
  } finally {
    activeToolTurns -= 1;
    if (!activeToolTurns) flushPendingMcpRegister();
  }
}
async function runRoundsBody(target, history, run) {
  const { profile, conversation, host, signal, overrides, tally, inbox = null } = run,
    status = run.onStatus || (() => {}),
    toolCache = new Map();
  // 一轮的墨当场扣：右下角的余墨跟着动，帮手的签上也跟着跳
  const spend = amount => {
    if (!(amount > 0)) return;
    tally.spent += amount;
    spendTokens(profile, amount, run.scope ? "helper" : run.kind || "main", tally.storeScope);
    renderQuota();
  };
  let resumed = 0,
    retrying = false;
  overrides.onRetry = n => {
    retrying = true;
    status(t`网络不稳 · 再试第 ${n} 回`);
  };
  // 结束标志之后也可能收到实数。只在读流退出时结算一次。
  // 上游报了这一轮的量就照它记——报成 0 也算报过（有的中转不把计量回传，别拿估算替它）；
  // 一个数都没给（不用 usage 的服务，或只回了个空对象）才按这一轮的输入与已写正文估，并给整答记上「含估算」。
  const settleRound = (roundStart, thoughtStart) => {
    const usage = target.usage,
      count = key => (usage?.[key] == null ? NaN : Number(usage[key])),
      total = count("total_tokens"),
      prompt = count("prompt_tokens"),
      completion = count("completion_tokens");
    let settled = usage;
    if (![total, prompt, completion].some(Number.isFinite)) {
      const prompt_tokens = requestSize(history, overrides),
        completion_tokens = estimateTokens([
          {
            content: target.content.slice(roundStart),
            reasoning_content: String(target.reasoning || "").slice(thoughtStart),
            tool_calls: (target.toolCalls || []).map(call => ({ function: { arguments: call.arguments } }))
          }
        ]);
      settled = { prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens, cached_tokens: 0 };
      tally.estimated = true;
    } else if (!Number.isFinite(total)) {
      // 只给了入、出两段：合起来算这一轮的量
      settled = { ...usage, total_tokens: (Number.isFinite(prompt) ? prompt : 0) + (Number.isFinite(completion) ? completion : 0) };
    }
    tally.usageKnown = true;
    for (const key of Object.keys(tally.usage)) tally.usage[key] += Number(settled[key] || 0);
    spend(Number(settled.total_tokens));
  };
  for (;;) {
    // 开工前等着的那几步（装历史、起 MCP、断线稍候）里已按了停：中止在先，后面挂上的监听再也等不到，当场作罢
    signal.throwIfAborted();
    target.toolCalls = null;
    const roundStart = target.content.length,
      thoughtStart = String(target.reasoning || "").length;
    if (!resumed) tally.replyStart = roundStart;
    let roundOpen = false;
    // 每一轮自己一个中止器：补言只停这一轮的流，整答的 signal 留给「停止」
    const round = new AbortController(),
      stopRound = () => round.abort();
    signal.addEventListener("abort", stopRound, { once: true });
    if (inbox) {
      inbox.round = round;
      inbox.roundStart = roundStart;
      inbox.reading = true;
    }
    try {
      await readReply(
        profile,
        history,
        round.signal,
        overrides,
        target,
        false,
        () => {
          roundOpen = tally.opened = true;
          if (retrying) status();
          retrying = false;
        },
        run.onFrame || null
      ).finally(() => {
        // 先结算，再改历史或开下一轮；下一次 readReply 会清掉当前的 usage。
        if (roundOpen) settleRound(roundStart, thoughtStart);
      });
      // 每轮都要有新正文或工具调用；之前的进度说明不能让工具之后的空回复冒充收尾
      if (!target.content.slice(roundStart).trim() && !target.toolCalls?.some(call => call.name))
        throw Object.assign(Error("模型本轮未返回正文或工具调用，答复尚未写完"), { midStream: true });
    } catch (error) {
      // 写到一半断了：已写的留着，稍候请它从断处接着写（半截的工具调用作废，这一轮重来），同一轮最多接两回，再断才算中断
      if (error.midStream && !signal.aborted && resumed < AUTO_RESUMES) {
        resumed += 1;
        noteBreak(target, error.message, true);
        const said = target.content.slice(roundStart);
        target.toolCalls = null;
        if (said.trim()) history.push({ role: "assistant", content: said }, { role: "user", content: prompt("assistant.resume") });
        status(error.finish === "length" ? t("写到输出上限 · 接着写") : t("网络不稳 · 稍候接着写"));
        if (error.finish !== "length") await restFor(2000 * resumed, signal);
        status();
        continue;
      }
      if (error.name !== "AbortError" || signal.aborted || !inbox?.queue.length) throw error;
      // 补言停下的：这一轮写到落点为止，已写的话与补言一起进历史，没执行的工具调用一律作废，随即再开一轮
      const written = target.content.slice(roundStart),
        said = forcedSteerRounds.has(round) ? written : trimToBoundary(written).replace(/\n+$/, "");
      target.content = target.content.slice(0, roundStart) + said;
      // 退回去的是这一轮的话：落在这一轮里的递给帮手的话跟着前移（补言递上时自会挪到落点）；回报的那一步在别处，不动
      for (const { note } of inbox.queue) if (typeof note?.at === "number") note.at = Math.min(note.at, target.content.length);
      target.toolCalls = null;
      if (said.trim()) history.push({ role: "assistant", content: said });
      await deliverSupplements(inbox, history, run.budget, host, { steer: true, target });
      target.content = paragraphBreak(target.content);
      continue;
    } finally {
      signal.removeEventListener("abort", stopRound);
      if (inbox) {
        inbox.reading = false;
        inbox.round = null;
        clearInterval(inbox.steerTimer);
        inbox.steerTimer = 0;
      }
    }
    resumed = 0; // 接续的次数按轮算：长活跑上几百轮，前面断过两回不该让后面再断就没得接
    const calls = (target.toolCalls || []).filter(call => call.name);
    if (!calls.length || !overrides.tools) {
      // 说完了就收尾，帮手还在后台也不等：回报到了另起一答（见 mailReport），等着的时候没有谁醒着。
      // 只剩用户的补言也照旧收尾，补言由 settleSupplements 作下一问送出。这一轮说着时已到的回报（或递给帮手的话）才当场递上接着做
      if (!inbox?.queue.some(item => item.report !== undefined)) {
        // 收尾前要它再看一眼的（主答的图，见 19-intent/10-store.js 的 intentGate）：递回一句话即接着这一答写，不另起。
        const entry = run.beforeEnd && overrides.tools ? await run.beforeEnd() : null;
        if (!entry) break;
        const said = target.content.slice(roundStart).trim();
        if (said) history.push({ role: "assistant", content: said });
        history.push(entry);
        target.content = paragraphBreak(target.content);
        continue;
      }
      const said = target.content.slice(roundStart).trim();
      if (said) history.push({ role: "assistant", content: said });
      await deliverSupplements(inbox, history, run.budget, host, { target });
      target.content = paragraphBreak(target.content);
      continue;
    }
    // 模型请求调用工具：记成步骤、执行、把结果作为 tool 消息回传，再让模型继续；历史里只带本轮新写的正文，前几轮的已在各自的 assistant 消息里
    /** @type {Step[]} */
    const steps = roundSteps(calls, target, run.scope);
    (target.steps ||= []).push(...steps);
    // 拟好的调用已入册成步骤，「正在拟」那一行随之撤下
    target.toolCalls = null;
    refreshSteps(host);
    history.push({
      role: "assistant",
      content: ownCopy(target.content.slice(roundStart)) || null,
      tool_calls: steps.map(step => ({
        id: step.id,
        type: "function",
        function: { name: step.name, arguments: replayArguments(step.arguments) }
      })),
      ...thoughtEcho(target, thoughtStart, profile)
    });
    const offered = new Set(overrides.tools.map(tool => tool.function?.name)),
      offeredMcp = new Map();
    for (const definition of overrides.tools) {
      const identity = mcpOfferIdentity.get(definition);
      if (identity) offeredMcp.set(definition.function.name, identity);
    }
    const { outcomes, images } = await runSteps(
      steps,
      conversation,
      host,
      signal,
      toolCache,
      offered,
      run.kind === "side",
      run.memory,
      offeredMcp
    );
    // 这一批跑着时按了「止」：工具结果不再装进历史、排着的补言也不在这里递（留给 settleSupplements 放回案上），就此停住
    signal.throwIfAborted();
    for (const step of steps) history.push({ role: "tool", tool_call_id: step.id, content: outcomes.get(step.id) ?? "" });
    // 它这一轮自己撮了要：此前的往来换成它写的笔记（见 60-context.js 的 foldByModel）
    foldByModel(history, overrides, steps, target);
    // 一轮做完之后要让它知道的（图里新转待复核的几项）：接在这一轮末一条工具结果后
    const after = run.afterRound ? await run.afterRound() : "";
    if (after) history.at(-1).content = `${history.at(-1).content}\n\n${after}`;
    if (images.length) attachToolImages(history, images, profile, overrides);
    if (inbox) await deliverSupplements(inbox, history, run.budget, host, { target });
    target.content = paragraphBreak(target.content);
  }
}
// 一答之内思考接得上：带工具调用的那一轮，模型为什么调这件工具的思考随调用一起送回。Anthropic、ChatGPT 订阅有带签名的思考块，
// 经 thinking_blocks 原样送回（桥接各换成该家的格式）；OpenAI 兼容接口（DeepSeek、Kimi、自部署的 Qwen 之类）没有签名，
// 这一轮的思绪原样送回——模板照它生成时的样子排出思考，前缀不变，缓存也接得上。字段名两家各认一个：DeepSeek、Kimi 认
// reasoning_content，新版 vLLM 只认 reasoning、旧名一声不响地丢掉（模型看不到自己这一答里先前想过什么，每轮从头想起，
// 一句补言能被它每轮重新「收到」一遍），所以两个都带，模板只取其一。
// 只在一答之内：下一问起前文是摘要，思考随之不带。不收这个字段的接口，去掉重发一回，此后这一页不再给它带
const echolessProfiles = new Set();
/** @param {Message|SubAgent} target @param {number} from 这一轮的思绪从哪起 @param {Profile} profile */
function thoughtEcho(target, from, profile) {
  if (target.thinkingBlocks?.length) return { thinking_blocks: target.thinkingBlocks };
  const thought = String(target.reasoning || "").slice(from);
  if (!thought.trim() || echolessProfiles.has(blindProfileKey(profile))) return {};
  const echo = ownCopy(thought);
  return { reasoning_content: echo, reasoning: echo };
}
// 一答之内改过较早的往来（旧截图换成一行字、撮要压掉前几轮、去图重发）：改处之后送回的思考块作废。Anthropic 新一代的签名记着
// 它之前的整段前文，前文一变，这些块再送回就是 400（preserved thinking；新开的账号一律查）。送出前与上回送出的对一遍——
// 逐条比对象与 content 引用，改过的就地换了新值、压掉的整段拼了新条——从第一处不同起去掉思考块，只去不改，此后照常往后接
const sentHistories = new WeakMap();
/** @param {Array<Record<string, any>>} history @param {Profile} profile */
function dropStaleThoughts(history, profile, overrides) {
  if (profile.api !== "anthropic") return;
  const sent = sentHistories.get(history) || [],
    from = sent.findIndex(([item, content], i) => history[i] !== item || item.content !== content);
  if (from < 0) return;
  for (let i = from; i < history.length; i++) {
    if (!Object.hasOwn(history[i], "thinking_blocks")) continue;
    delete history[i].thinking_blocks;
    invalidateRequestSize(overrides, i);
  }
}
/** @param {Profile} profile */
function rememberSentHistory(history, profile) {
  if (profile.api === "anthropic")
    sentHistories.set(
      history,
      history.map(item => [item, item.content])
    );
}
/** 请求被拒、报错说起思考或多出的字段：去掉送回的思绪，有可去的才算数 @param {Profile} profile */
function dropThoughtEcho(history, profile, message, overrides) {
  if (!/reasoning|thinking|signature|extra|unrecognized|additional|unknown|not permitted/i.test(message)) return false;
  let dropped = false;
  for (const [i, item] of history.entries()) {
    if (item.reasoning_content === undefined) continue;
    delete item.reasoning_content;
    delete item.reasoning;
    invalidateRequestSize(overrides, i);
    dropped = true;
  }
  if (dropped) echolessProfiles.add(blindProfileKey(profile));
  return dropped;
}
// 工具交回的图（游目截的画面之类）：tool 消息只收文字，图另起一条用户消息紧随工具结果（Anthropic 那头并进同一条）。
// 一答里只留最新的一批，先前的换成一行字——浏览时连截十张也只背一张；下一问起不再带，行迹摘要里有那一步即可。
// 看不了图的模型：带图被拒就去掉图重发一回（见 readReply），此后这一页不再给它附图
const toolImageMessages = new WeakSet(),
  blindProfiles = new Set();
// 同一配置 ID 改接另一模型时不能继承旧模型的「看不了图」判定。
// API 形式、端点与模型 ID 共同标识实际的图像能力。
const blindProfileKey = profile => JSON.stringify([profileApi(profile), profile.baseUrl || "", profile.model || ""]);
/** @param {Profile} profile */
function attachToolImages(history, images, profile, overrides) {
  for (const [i, message] of history.entries())
    if (toolImageMessages.has(message)) {
      toolImageMessages.delete(message);
      message.content = prompt("assistant.toolImagesStale");
      invalidateRequestSize(overrides, i);
    }
  if (blindProfiles.has(blindProfileKey(profile))) return;
  const message = {
    role: "user",
    content: [
      { type: "text", text: prompt("assistant.toolImages") },
      ...images.map(url => ({ type: "image_url", image_url: { url, detail: "auto" } }))
    ]
  };
  toolImageMessages.add(message);
  history.push(message);
}
// 报错说的是这一张图不行（太大、尺寸、格式解不开），而不是这个模型不收图
const IMAGE_REJECTED =
  /too large|exceed|maximum|\bsize|dimension|pixel|\d\s*MB|format|media.?type|mime|decode|could not process|invalid image|corrupt|heic|heif|过大|超过|尺寸|格式/i;
/** 请求被拒、报错说起图时去掉附上的图重发：有图可去才算数。说这个模型不收图的，这一页此后不再给它附图；
 * 说的是这一张（太大、格式不认）只去掉这一回——一张手机原图被拒，不该从此把它当成看不了图的。
 * 别的 4xx（思考签名、参数）不能算到图头上 @param {Profile} profile */
function dropToolImages(history, profile, message, overrides) {
  if (!/image|vision|multi-?modal|图/i.test(message)) return false;
  const blind = !IMAGE_REJECTED.test(message),
    dropped = stripImages(history, blind, overrides);
  if (dropped && blind) blindProfiles.add(blindProfileKey(profile));
  return dropped;
}
// 历史里的图一概换成一句话：工具交回的整条换掉，用户发的（这一问、最近带图的那一问，见 keptImageQuestion）逐张换。
// 已认定看不了图的模型，每次发出前先过一遍（见 readReply），不必每问先被拒一回
function stripImages(history, blind, overrides) {
  let dropped = false;
  for (const [i, message] of history.entries()) {
    if (toolImageMessages.has(message)) {
      toolImageMessages.delete(message);
      message.content = prompt(blind ? "assistant.toolImagesBlind" : "assistant.imageRejected");
    } else if (Array.isArray(message.content) && message.content.some(part => part?.type === "image_url")) {
      message.content = message.content.map(part =>
        part?.type === "image_url" ? { type: "text", text: prompt(blind ? "assistant.imageBlind" : "assistant.imageRejected") } : part
      );
    } else continue;
    invalidateRequestSize(overrides, i);
    dropped = true;
  }
  return dropped;
}
/** @param {Profile} profile */
function prepareReplyHistory(history, profile, overrides, blind) {
  if (blind) stripImages(history, true, overrides);
  dropStaleThoughts(history, profile, overrides);
}
// 收尾：裁掉正文首尾的空行；开头裁了几行，步骤记的偏移一起前移，不然时间线上每段话都错位、被切在字中间
/** @param {Message|SubAgent} target */
function trimReply(target) {
  const lead = target.content.match(/^\n*/)[0].length;
  target.content = target.content.replace(/^\n+|\n+$/g, "");
  // 正文偏移有两种：步骤落点 step.at 与撮要接回点 fold.until。裁掉开头几行时一起回移，
  // 不然重装时 base 比真实边界晚 lead 个字符，笔记接回正文处会啃掉这几个字（见报告 09）
  if (lead)
    for (const step of target.steps || []) {
      if (typeof step.at === "number") step.at = Math.max(0, step.at - lead);
      if (typeof step.fold?.until === "number") step.fold.until = Math.max(0, step.fold.until - lead);
    }
  return lead;
}
// 向模型要一轮回复，写进 target（正文、思绪、工具调用、用量）。桥接交回的都是事件流（整份回来的它也摆成一块，见 server/model/index.js 的 eventBody）
// onOpen：接口接下请求、开始回话时叫一声——从这一刻起这一轮就在花墨了，中途停止也得记账；onFrame 逐帧交给 readSse（旁注面板用来跟随滚动）
/**
 * @param {Profile} profile
 * @param {Message|SubAgent} target 主消息或帮手（拟题 / 压缩的临时对象也按 Message 的样子造）
 */
async function readReply(profile, history, signal, overrides, target, retried = false, onOpen = null, onFrame = null) {
  target.thinkingBlocks = null;
  target.usage = null;
  // 撮要预判与发送读数都按实际会送出的前文来算；重装前文或压过往来后，再清一遍去图与签名。
  const key = blindProfileKey(profile),
    wasBlind = blindProfiles.has(key);
  prepareReplyHistory(history, profile, overrides, wasBlind);
  const folded = !retried && (await keepInWindow(profile, history, signal, overrides, { target })),
    blind = blindProfiles.has(key);
  if (folded || blind !== wasBlind) prepareReplyHistory(history, profile, overrides, blind);
  rememberSentHistory(history, profile);
  // 每次发送前公布这份请求的估算，不沿用上一轮显示的实测。
  overrides.onSize?.(requestSize(history, overrides));
  const response = await requestPatiently(profile, history, signal, overrides);
  if (!response.ok) {
    const message = await describeResponseError(response);
    // 接口不认这个思考档位：记下它认的几档，换成最接近的一档重发一次；再不行才算失败
    const sent = reasoningFields(profile, overrides.reasoning).reasoning_effort;
    if (!retried && sent && learnReasoningLevels(profile, message, sent)) {
      const level = nearestReasoning(profile, overrides.reasoning);
      toast(t`此模型的思考档位为 ${profileReasoningLevels(profile).map(reasoningLabel).join(" / ")}，已改用「${reasoningLabel(level)}」`);
      renderModelTriggers();
      return readReply(profile, history, signal, overrides, target, true, onOpen, onFrame);
    }
    // 接口回说放不下：压掉这一答较早的往来再发一回；已无可压的，原样报错。429 是限流（「tokens per min」也带 token 与 limit），不算
    const overflow = response.status !== 429 && contextOverflow(message);
    if (overflow) learnContextWindow(profile, message);
    if (overflow && (await keepInWindow(profile, history, signal, overrides, { overflow: true, target })))
      return readReply(profile, history, signal, overrides, target, true, onOpen, onFrame);
    // 送回的思绪不收（见 thoughtEcho）、附了工具交回的图被拒（多半是看不了图的模型）：去掉再发一回
    if (
      !retried &&
      !overflow &&
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 429 &&
      (dropThoughtEcho(history, profile, message, overrides) || dropToolImages(history, profile, message, overrides))
    )
      return readReply(profile, history, signal, overrides, target, true, onOpen, onFrame);
    throw Error(message);
  }
  onOpen?.();
  // 帮手与消息的流式字段一致（content / reasoning / toolCalls / usage），readSse 按消息处理
  const sink = /** @type {Message} */ (target);
  // 记下这次请求实际的提示用量，下一轮据此估算会不会撑破窗口
  const sentAt = history.length,
    wrote = target.content.length,
    note = () => {
      const tokens = Number(target.usage?.prompt_tokens);
      if (!(tokens > 0) || !Number.isFinite(tokens)) return;
      overrides.seen = { at: sentAt, tokens };
      overrides.onSize?.(tokens);
    };
  return readSse(response, sink, { onFrame }).then(note, async error => {
    if (error.name === "AbortError") throw error;
    const contextLength = error.finish === "context_length";
    if (!contextLength && cutAtToolCall(error, target)) return note();
    // 流里才说放不下（开口前没拦住）：与请求被拒时一样，压了再发一回
    if (
      (contextLength || !error.finish) &&
      !retried &&
      target.content.length === wrote &&
      !target.toolCalls?.length &&
      (contextLength || contextOverflow(error.message)) &&
      (await keepInWindow(profile, history, signal, overrides, { overflow: true, target }))
    )
      return readReply(profile, history, signal, overrides, target, true, onOpen, onFrame);
    // 开了口才断的（掉线、上游掐线、静默超时、写到输出上限）：记一笔，runRounds 据此接着写而不是整答作废；被拦下的不接
    if (!contextLength && !REFUSED_FINISH.test(error.finish || "")) error.midStream = true;
    throw error;
  });
}
// 一问一答的小请求（拟题、撮要）：答复读进一条不进对话的消息，流式、整份都认；花的墨记在模型上，接口没报用量的按字估
/** @param {Profile} profile @param {string} ask 发出去的那一问 @returns {Promise<Message>} */
async function readAside(response, profile, ask, scope = bootstrap.store) {
  const { reply, tokens } = await readWhole(response, ask);
  spendTokens(profile, tokens, "main", scope);
  renderQuota();
  return reply;
}
/** 一问一答的答复整段读下（流式与否都行），连同花了多少墨（接口没报就估） @param {Response} response @param {string} ask */
async function readWhole(response, ask) {
  /** @type {Message} */
  const reply = { id: `aside-${uid()}`, role: "assistant", content: "", timestamp: now() };
  // live: false —— 这一路（拟题、撮要、审查）的答复不进页面，不按帧匀速写出、也不为它存盘
  await readSse(response, reply, { live: false });
  return { reply, tokens: Number(reply.usage?.total_tokens || 0) || estimateTokens([{ content: ask }, { content: reply.content }]) };
}
// 写到输出上限、截在工具调用中间：拟好的调用照常交下去——参数残缺的由登记表回一句「太长了，分几次写」（见 15-tools/00-registry.js），
// 模型才知道该改写法。当成断线重来，它每回都照样写到上限，烧满三遍落成中断
function cutAtToolCall(error, target) {
  return error.finish === "length" && !!target.toolCalls?.some(call => call.name);
}
// 途中断过一回记一笔：只留最近十回，续写不清
function noteBreak(target, why, auto = false) {
  target.breaks = [...(target.breaks || []), { at: now(), why: String(why || "").slice(0, 200), ...(auto ? { auto } : {}) }].slice(-10);
}
// 网络一晃就断太脆：接口没接下请求时（连不上、限流、5xx、过载）等一等再试，间隔渐长，接口给了 Retry-After 就照它等；
// 断网时等网回来再试。参数错、鉴权错这类 4xx 试也白试，原样交回。overrides.onRetry 用来在页面上说一声「第几次重试」。
// 远端撑五分钟上下（对方一阵 5xx、代理换线都扛得过去，无人值守的长活不至于就此停住；「止」随时收回）；本机的只试前四回——
// 本机服务停了是人自己关的，干等没有用
const RETRY_DELAYS = [1000, 2000, 4000, 8000, 15000, 30000, 60000, 60000, 60000, 60000],
  LOCAL_RETRIES = 4;
const retryableStatus = status => status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
/** 等 ms 毫秒（断网就等到网回来；local：本机模型不靠外网，不等）；中途停止即抛 AbortError */
function restFor(ms, signal, local = false) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(Error("已停止"), { name: "AbortError" }));
    const done = () => {
      clearTimeout(timer);
      removeEventListener("online", wake);
      signal?.removeEventListener("abort", stop);
    };
    const wake = () => {
      done();
      resolve(null);
    };
    const stop = () => {
      done();
      reject(Object.assign(Error("已停止"), { name: "AbortError" }));
    };
    const timer = setTimeout(() => (navigator.onLine || local ? wake() : addEventListener("online", wake, { once: true })), ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}
// 429 里说的是额度用完了（不是限流）：等多久也不会好，当场交回真正的原因。按分钟计的配额（Gemini 也叫 quota）仍是限流，照等
const QUOTA_GONE = /insufficient_quota|quota|billing|balance|credit|余额|欠费|额度/i,
  RATE_ONLY = /per.?minute|\brpm\b|\btpm\b|rate.?limit|每分钟/i;
/** @param {Profile} profile */
async function requestPatiently(profile, history, signal, overrides) {
  const local = /^https?:\/\/(localhost|127\.|\[::1\]|0\.0\.0\.0|192\.168\.|10\.)/i.test(String(profile.baseUrl || ""));
  for (let attempt = 0; ; attempt++) {
    let wait = local && attempt >= LOCAL_RETRIES ? undefined : RETRY_DELAYS[attempt];
    try {
      const response = await requestChat(profile, history, signal, overrides);
      if (response.ok || !retryableStatus(response.status) || wait === undefined) return response;
      if (response.status === 429) {
        const said = await response
          .clone()
          .text()
          .catch(() => "");
        if (QUOTA_GONE.test(said) && !RATE_ONLY.test(said)) return response;
      }
      const after = Number(response.headers.get("retry-after"));
      if (after > 0) wait = Math.min(after * 1000, 60000);
      response.body?.cancel().catch(() => {});
    } catch (error) {
      if (error.name === "AbortError" || wait === undefined) throw error;
    }
    overrides.onRetry?.(attempt + 1);
    await restFor(wait, signal, local);
  }
}
// 一答收尾（停了、断了也算）照 tally 写回用量；各轮都没报实数时按整份历史估一回。已当场扣掉的墨不再扣。
/**
 * @param {Profile} profile
 * @param {Message} assistant
 * @param {ReturnType<typeof newTally>} tally
 * @param {UsageKind} [kind]
 */
function accountUsage(profile, assistant, requestMessages, tally, kind = "main") {
  assistant.usage = tally.usageKnown ? tally.usage : null;
  // 某几轮报 0、别轮有实数：那是上游在报，照实数记。
  // 整答一分实数都没有（上游把每轮都报成 0，或只回空对象）而开过流：按整份历史估一回，不白跑——与早先「一次 usage 都没拿到」同口径。
  const fellBack = !(tally.usage.total_tokens > 0) && tally.opened,
    consumed = fellBack
      ? estimateTokens(requestMessages) + estimateTokens([{ content: String(assistant.content || "") }])
      : tally.usage.total_tokens;
  if (!(consumed > 0)) return;
  const remaining = consumed - tally.spent;
  const live =
    remaining > 0 ? spendTokens(profile, remaining, kind, tally.storeScope) : profiles().find(p => p.id === profile.id) || profile;
  assistant.tokenCount = consumed;
  assistant.tokenEstimated = tally.estimated || fellBack;
  if (quotaExhausted(live)) toast(t("此答写毕，余墨已尽；换个模型可续"));
  renderQuota();
}
