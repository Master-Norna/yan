// 言 · 对话引擎 · 发送：开工前的闸、起一问、补言、停止
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
// 准备工作目录或重连桥接时还没有生成任务；这段等待里再次点发送、重答、改问、续写都不能再起一问。
let sendPreparing = false;
// 备寄状态一改，发送印与旧续稿入口一起刷新：备寄期间不许取回旧续稿——
// 寄出时会按点发送那一刻的稿相减，这时取回的旧稿会被当成等待期间新打的字，剪掉刚发出的那段开头
function setSendPreparing(value) {
  sendPreparing = value;
  renderSendButtons();
  renderOldTail();
}
// 消息上的重答、改问、续写与发送共用这一道闸
async function preparing(task) {
  if (sendPreparing) return false;
  setSendPreparing(true);
  try {
    return await task();
  } finally {
    setSendPreparing(false);
  }
}
// 开工前：工作目录立起来，再向桥接认领这段对话——两页同时开工，桥接按先来后到只放一页（见 claimConversation）
/** @param {Conversation} c */
async function prepareTurn(c, { fresh = false } = {}) {
  if (!(await ensureWorkReady(c))) return false;
  if (!(await claimTurn(c))) return false;
  return !conversationRunning(c.id) && (fresh || store.conversations.includes(c));
}
// 任何开工入口都认这一道：正文、新对话、旁注、续帮手与回报。目录准备由各入口按需做；
// 认领要等桥接，回来后按当前那份对话重看目录，期间开始的退回不能被漏过。quiet 供回报稍候重试，不反复弹提示。
/** @param {Conversation} c @param {{ quiet?: boolean }} [options] */
async function claimTurn(c, { quiet = false } = {}) {
  const denied = text => {
    if (!quiet) toast(t(text));
    return false;
  };
  if (rewindingOver(c)) return denied("正在退回目录，稍后再发");
  if (runningElsewhere(c.id) || !(await claimConversation(c.id, workRoot(c))))
    return denied("此对话或相交目录正在另一页面作答或退回，稍后再发");
  // 等的这一会儿，后台回报可能已在这段里另起了一答，这段也可能已被删掉。正退回目录的不开工：动手写下的会被退回盖掉
  const live = store.conversations.find(item => item.id === c.id) || c;
  return rewindingOver(live) ? denied("正在退回目录，稍后再发") : true;
}
async function sendOrStop() {
  if (sendPreparing) return;
  // 作答途中：输入框里有话就是补言，递给正在作答的模型；空着才是停止
  if (conversationRunning()) return composerHasContent() ? sendSupplement() : stopGeneration();
  if (crewRunning() && !composerHasContent()) return stopGeneration();
  // 另一个页面正在这段对话里作答：这边只跟着看，写完再说（话留在输入框里）
  if (runningElsewhere()) return toast(t("此对话正在另一页面作答，稍后再发"));
  const input = currentConversation() ? $("#chatInput") : $("#welcomeInput");
  const text = input.value.trim();
  if (!text && !pendingAttachments.length && !pendingQuote) return;
  setSendPreparing(true);
  let releaseAttachments = () => {};
  try {
    const profile = activeProfile();
    if (!profile) {
      toast(t("请先接入模型"));
      return openSettings("models");
    }
    if (quotaBlocked(profile)) {
      if (currentConversation()) renderConversation();
      toast(quotaExhausted(profile) ? t("余墨已尽，请调高上限或更换模型") : t("余墨不足：进行中的对话已占去余量，请稍候或调高上限"));
      return;
    }
    // 案上的东西与所属对话在点发送这一刻就定下：等工作目录的工夫里用户可能已换到别的对话，
    // 输入框、待发的附件与引文都换成了那一段的草稿，不能等完了再去读
    const sendingDraftKey = draftKey(),
      snapshot = composerSnapshot(input);
    releaseAttachments = holdAttachments(snapshot.attachments);
    let c = currentConversation(),
      fresh = !c;
    if (!c) {
      const pending = welcomeWorkdir();
      // 行：先把工作目录立起来，立不起来就不发
      if (pending && profile.tools === false) {
        toast(t("当前模型已关闭本机工具，请在模型高级配置中开启"));
        return;
      }
      c = {
        id: uid(),
        title: titleFrom(snapshot.content || snapshot.quote?.text || "", snapshot.attachments),
        forks: [],
        threads: [],
        createdAt: now(),
        updatedAt: now(),
        profileId: profile.id,
        messages: [],
        workdir: pending,
        presetId: presetOf(null)?.id || "",
        groupId: pendingGroup()?.id || "",
        commandPolicy: pendingCommandPolicy(),
        reasoning: normalizeReasoning(profile.reasoning)
      };
    }
    if (!(await prepareTurn(c, { fresh }))) return;
    // 还在点发送的那个输入框前：照常收走案上的东西；已换走了：发的是当时那份，那份草稿里减去发出的、等待时接着写的留着，
    // 眼前这段的输入框不动，也不把人拉回来
    const stayed = draftKey() === sendingDraftKey;
    if (fresh) {
      delete store.settings.pendingGroupId;
      closeChipPop();
      store.conversations.unshift(c);
      if (stayed) currentId = c.id;
    }
    let user;
    if (stayed) user = takeComposer(input, sendingDraftKey, snapshot);
    else {
      user = composerMessage(snapshot);
      // 别页在这段工夫里换过这一稿就整份留着，不按前缀相减（见 takeComposer 的同一层意思）
      const pending = tailDraft(sendingDraftKey);
      if (pending) putTailDraft(sendingDraftKey, composerRest(pending, snapshot));
      else if (!draftReplaced(sendingDraftKey)) {
        const rest = composerRest(normalizeDraft(store.drafts?.[sendingDraftKey]), snapshot);
        store.drafts ||= {};
        if (rest.text || rest.attachments.length || rest.quote) store.drafts[sendingDraftKey] = { ...rest, updatedAt: now() };
        else delete store.drafts[sendingDraftKey];
      }
    }
    return startTurn(c, user, profile);
  } finally {
    releaseAttachments();
    setSendPreparing(false);
  }
}
// 案上此刻的东西：话、附件、引文（换对话时 restoreDraft 会把附件、引文整个换成另一份，这里拿住的仍是这一份）
function composerSnapshot(input) {
  return { content: input.value.trim(), attachments: [...pendingAttachments], quote: pendingQuote };
}
/** @returns {Message} */
function composerMessage({ content, attachments, quote }) {
  return { id: uid(), role: "user", content, timestamp: now(), attachments, ...(quote ? { quote } : {}) };
}
// 案上（或已换走时存下的草稿）减去发出去的那份：等待开工的工夫里接着写的、又置入的留着。草稿里的附件、引文是副本，按 id、按文认
/** @param {Draft} draft */
function composerRest({ text, attachments, quote = null }, snapshot) {
  const typed = text.trim(),
    sent = new Set(snapshot.attachments.map(file => file.id));
  return {
    text: typed.startsWith(snapshot.content) ? typed.slice(snapshot.content.length).trim() : typed,
    attachments: attachments.filter(file => !sent.has(file.id)),
    quote: quote && quote.text === snapshot.quote?.text ? null : quote
  };
}
// 把案上的东西（话、附件、引文）收成一条用户消息，输入框与草稿随之清空。
// snapshot：点发送那一刻拍下的；等待开工的工夫里接着写的、又置入的不在其中，留在案上
// 寄出之后把这一稿落回存储：别页在等着开工的工夫换过的（replaced）整份留着，
// 本页接着打的只留发出之后新添的那一截。返回的是本页案上还剩的
/** @param {string} key @param {Draft} local @param {{content: string, attachments: any[], quote: any}} snapshot */
function settleComposerDraft(key, local, snapshot, replaced) {
  const rest = composerRest(local, snapshot);
  if (replaced) return rest;
  delete store.drafts[key];
  // 新对话在点发送后才有 id：留下的那点草稿记到它名下
  if (rest.text || rest.attachments.length || rest.quote)
    store.drafts[draftKey()] = {
      text: rest.text,
      attachments: rest.attachments.map(file => ({ ...file })),
      quote: rest.quote,
      updatedAt: now()
    };
  return rest;
}
/** @returns {Message} */
function takeComposer(input, key = draftKey(), snapshot = composerSnapshot(input), { replaced = draftReplaced(key) } = {}) {
  const user = composerMessage(snapshot),
    rest = settleComposerDraft(key, { text: input.value, attachments: pendingAttachments, quote: pendingQuote }, snapshot, replaced);
  // 别页换过的稿整份留在存储里：这一页只寄走了自己那份，按前缀相减会削掉人家的前半截，一删了之更是整个抹掉
  dropTailDraft(key);
  if (replaced) putTailDraft(draftKey(), rest);
  input.value = rest.text;
  input.style.height = "auto";
  pendingAttachments = rest.attachments;
  pendingQuote = rest.quote;
  if (rest.text) grow(input);
  renderAttachments();
  renderQuote();
  // 这一页此后对着的是眼下这一份：别拿旧字把存储里的稿盖回去
  markDraftSynced(input);
  return user;
}
// 起一问：用户消息与待写的一答一起入册，随即向模型要回复
/**
 * @param {Conversation} c
 * @param {Message} user
 * @param {Profile} profile
 */
async function startTurn(c, user, profile, { follow = true } = {}) {
  const assistant = newAssistant(profile);
  c.messages.push(user, assistant);
  c.updatedAt = now();
  c.profileId = profile.id;
  saveStore();
  // 亲手发的问滚到底；回报唤起的、补言另起的不是这一刻发的，正往上翻着读的人不拽下去
  if (currentId === c.id) render(follow || followBottom);
  else renderHistory();
  // 头一问一发出就拟题，与作答并行：侧栏里立刻是个像样的名字，不用等一答写完；没拟成的，那一答收尾时再试
  if (c.messages.filter(m => m.role === "user").length === 1) void maybeAutoTitle(c, profile);
  await streamReply(c, assistant, profile);
}
// 补言：模型作答途中用户再寄来的话，是引导不是排队。先落在行迹里它到达的那一刻（一步「补言 · 待寄」）；模型正在写着，
// 就等它说到一个自然的落点（见 watchSteer：思考写完、句尾或段落尾、代码围栏闭合）把这一轮的流停下、已写的留着，随即连同补言
// 再请它开口——它读了这句接着写，可就此改道；正在拟工具调用或跑着工具时不停，等结果交回、模型再开口之前递上；
// 这一答若已在收尾、不再有下一回合，就在落笔后作为新的一问送出。引导是为了答得更好，默认不硬掐；
// 急时由用户点那一步上的折箭头，不等落点当场递上（sendSupplementNow）
// 断线后请模型接着写的那句话：手点「继续生成」与自动续写共用
const AUTO_RESUMES = 2;
// 一轮说完、下一轮起笔前隔一个空段；这一轮什么也没说（只调了工具）就不隔，免得正文攒下一串空行
function paragraphBreak(text) {
  return /\S/.test(text) && !text.endsWith("\n\n") ? `${text}\n\n` : text;
}
function sendSupplement() {
  const c = currentConversation(),
    job = c && requestJob(c.id),
    assistant = c?.messages.find(message => message.id === job?.assistantId);
  // 作业还在、这一答却已收尾（成品条还在解析链接的那段）：照旧收进队列——settleSupplements 会把
  // 写完的另起一问、停了的放回案上。此前这里落到 stopGeneration，话被静默吞掉，还顺手停了后台帮手。
  if (!c || !job || !assistant) return stopGeneration();
  const user = takeComposer($("#chatInput"));
  // 引文另记在这一步上：行迹里画短的那句（游目圈点的连同画面），给模型的那份（带网址与各处的位置）递上时才拼进去（见 50-note.js 的 replay）
  const text = user.content || user.quote?.text || "";
  /** @type {Step} */
  const step = {
    id: `note_${uid().slice(0, 8)}`,
    name: "user_note",
    arguments: "{}",
    status: "running",
    title: text.split("\n").find(Boolean)?.slice(0, 80) || "",
    note: user.content,
    ...(user.quote ? { quote: user.quote } : {}),
    attachments: user.attachments?.length ? user.attachments : undefined,
    at: assistant.content.length,
    atSeq: nextStepAtSeq(assistant),
    rat: String(assistant.reasoning || "").length
  };
  (job.queue ||= []).push({ user, step });
  (assistant.steps ||= []).push(step);
  saveStoreSoon();
  refreshSteps(assistant);
  renderSendButtons();
  if (followBottom) scrollBottom();
  // 模型正写着：盯着它说到落点再停这一轮，streamReply 的循环接手——已写的留下，补言递上，随即再请它开口；
  // 正跑着指令：转入后台接着跑，结果当即交回，补言随之递上
  if (job.reading) watchSteer(job, assistant);
  releaseForeground(c.id);
}
// 补言那一步上的折箭头：不等落点，当场停下这一轮递上，已写的正文与思绪都留着——留给特殊情况，平时仍等自然落点。
// 工具正跑着时本就没有这一轮可停，结果一交回就递
/** @type {WeakSet<AbortController>} */
const forcedSteerRounds = new WeakSet();
function sendSupplementNow() {
  const job = requestJob();
  if (!job?.queue?.some(item => item.user)) return;
  if (!job.reading || !job.round) return toast(t("工具执行完毕即递上"));
  clearInterval(job.steerTimer);
  job.steerTimer = 0;
  forcedSteerRounds.add(job.round);
  job.round.abort();
}
// 补言到了不是立刻停——像人插话也等对方一句说完，且不设时限：正在思考就等思考写完（正文起笔），想多久都等；
// 正在拟工具调用就不停，等结果交回时递；正在写正文就等到句尾或段落尾、且不在代码围栏里（围栏等它闭合）。
// 每 120ms 看一眼；流自己先到头了就不停（回合边界或收尾处理）
// 句尾标点：换行、中文句末、省略号；英文句号另判——小数点与编号（3.14、1.）不算
const SENTENCE_END_MARKS = "\n。！？!?…";
// 句末标点后可紧跟的收尾引号、括号："Hi."、(done.)、好。”
const SENTENCE_CLOSERS = `"'”’」』）)］]｝}】》〉`;
function isSentenceEndMark(text, at) {
  const ch = text[at];
  return SENTENCE_END_MARKS.includes(ch) || (ch === "." && !/\d/.test(text[at - 1] || ""));
}
// 这段写到此刻是否正好停在句尾（末尾可带空白与收尾引号、括号）
function atSentenceEnd(text) {
  let at = text.length;
  while (at > 0 && /\s/.test(text[at - 1])) at--;
  while (at > 0 && SENTENCE_CLOSERS.includes(text[at - 1])) at--;
  return at > 0 && isSentenceEndMark(text, at - 1);
}
/** @param {Message} assistant */
function watchSteer(job, assistant) {
  if (job.steerTimer) return;
  job.steerTimer = setInterval(() => {
    const stop = () => {
      clearInterval(job.steerTimer);
      job.steerTimer = 0;
    };
    if (!job.reading || !job.round) return stop();
    if (assistant.toolCalls?.length) return; // 正在拟调用：等它拟完，结果交回时递
    const said = assistant.content.slice(job.roundStart || 0);
    if (!said.trim()) return; // 还在想（或还没开口）：等
    if (inOpenFence(said) || !atSentenceEnd(said)) return;
    stop();
    job.round.abort();
  }, 120);
}
// 停的位置若略过了句尾，把多出的那几个字退回去，落点干净（标点后紧跟的收尾引号、括号算在落点里）
function trimToBoundary(text) {
  for (let at = text.length - 1; at >= 0; at--) {
    if (!isSentenceEndMark(text, at)) continue;
    let end = at + 1;
    while (end < text.length && SENTENCE_CLOSERS.includes(text[end])) end++;
    return text.length - end < 120 ? text.slice(0, end) : text;
  }
  return text;
}
// 回合边界：把收件口里排着的递给模型（历史里接在工具结果之后，或接在被掐断的半截话之后）——补言的那一步打勾；
// 帮手的回报原样作一条消息递上（它那一步在帮手做完时已收尾）；主模型递给帮手的话（note）同回报一样递，那一步打勾。
// host 是步骤画在哪条消息上，target 是这几步落在谁的时间线上（帮手的落在它自己的正文里，画在主答的差遣卡上）
/** @param {Message} host @param {{ steer?: boolean, target?: Message|SubAgent }} [options] */
async function deliverSupplements(job, history, budget, host, options = {}) {
  const { steer = false } = options,
    target = options.target || host;
  const queue = job.queue || [];
  job.queue = [];
  // 递送途中按了「止」：已递上的算数，没递上的原样还回收件口——收尾时放回案上或另起一答，不能在这里打勾
  const stopped = () => !!job.controller?.signal.aborted;
  let sent = 0;
  try {
    for (; sent < queue.length && !stopped(); sent += 1) {
      const { user, step, report, note } = queue[sent];
      const mark = report !== undefined ? note : step;
      // 没落进行迹的回报（找不到挂它的那一答）：照原话递上，往后无处重装
      if (!mark) {
        if (report) history.push({ role: "user", content: report });
        continue;
      }
      // 递上的话由那一步登记的 replay 写成，往后重装这一答也经它（见 answerParts）：模型往后读到的与此刻一字不差。
      // 几份回报并作一问的：原文都在头一份上，其余几份只落行迹里那一步
      if (report) mark.report = report;
      if (steer && user) mark.steer = true;
      const entry = await TOOLS.get(mark.name)?.replay?.(mark, { latest: true, budget, readable: job.readDocument });
      // replay 可能等上几十秒（附件、翻页）：回来时已按了「止」，这一条不算递上
      if (stopped()) break;
      if (entry) history.push(entry);
      // 那一步挪到递上的地方：到达之后、递上之前写下的话（想着想着起笔的一句、拟调用前的一段）是模型读到它之前写的，
      // 往后重装按 at 拆开这一答，留在到达处，模型下一问看到的先后就与当时不同
      mark.at = target.content.length;
      mark.atSeq = nextStepAtSeq(target);
      mark.rat = String(target.reasoning || "").length;
      mark.status = "done";
      mark.result = steer ? "引路" : "";
    }
  } finally {
    // 没递上的留在收件口最前面，按到达的先后等下一次
    const rest = queue.slice(sent);
    if (rest.length) job.queue = [...rest, ...(job.queue || [])];
  }
  // 递出去就立刻打勾。不补这一下，纯文字作答里没有下一个工具轮来顺带重画，
  // 那枚「待寄」会一直转到整答写完——模型早读到了，页面上还像没送出去
  if (sent) {
    saveStoreSoon();
    refreshSteps(host);
  }
}
// 未递出去的补言放回案上：与后来已有的草稿、引文、附件合并，不丢字，也不另起一问。
// 收尾时没递成的、刷新后还在「待寄」的，都走这一条。
/** @param {Conversation} conversation @param {Array<{content?: string, quote?: any, attachments?: any[]}>} users */
function putSupplementsBack(conversation, users, { quiet = false } = {}) {
  if (!users.length) return;
  const quote = users.length === 1 ? users[0].quote || null : null,
    contents = users.map(u => (!quote && u.quote ? quotedText(u) : u.content)),
    key = draftKey(conversation.id),
    tail = tailDraft(key),
    draft = tail ?? draftRecord(conversation.id),
    keepQuote = quote && !draft.quote && !draft.text && !draft.attachments.length,
    merged = {
      text: [draft.text, ...(quote && !keepQuote ? [quotedText(users[0])] : contents)].filter(Boolean).join("\n\n"),
      attachments: [...draft.attachments, ...users.flatMap(u => u.attachments || [])],
      quote: draft.quote || (keepQuote ? quote : null)
    };
  if (tail) putTailDraft(key, merged);
  else {
    store.drafts ||= {};
    store.drafts[key] = { ...merged, updatedAt: now() };
  }
  if (currentId === conversation.id && view === "chat") restoreDraft();
  if (!quiet) toast(t("这一答未写完，补言已放回案上"));
}
// 收尾时还没递出去的补言：从行迹里撤下，整答顺利写完的作为新的一问接着送；停了、断了的放回案上，话不能丢
/**
 * @param {Conversation} conversation
 * @param {Message} assistant
 * @param {Profile} profile
 * @returns {boolean} 这段对话接着还有一答（补言另起的一问、回报另起的一答）
 */
function settleSupplements(conversation, assistant, job, profile) {
  const queue = (job.queue || []).filter(item => item.user),
    reports = (job.queue || []).filter(item => item.report !== undefined);
  job.queue = [];
  // 回报在行迹里落的那一步还没递到：撤下，回报另起一答（那里有它自己的细线）
  const unsent = new Set(reports.map(item => item.note?.id).filter(Boolean));
  if (unsent.size) assistant.steps = (assistant.steps || []).filter(step => !unsent.has(step.id));
  for (const item of reports) delete item.note;
  // 收尾前才到的回报照没在作答时寄。补言若另起一问，回报就并进那一答，故先排补言、后寄回报。
  // 用户按了「止」，不再用未递的帮手回报叫醒主答；后台与定时是候，照常寄。
  const mail = () => {
    const stopped = assistant.status === "stopped" || job.controller?.signal.aborted;
    for (const item of reports) if (!stopped || item.relay?.kind === "bg" || item.relay?.kind === "timer") mailReport(conversation, item);
    return mailbags.has(conversation.id);
  };
  if (!queue.length) return mail();
  const ids = new Set(queue.map(item => item.step.id));
  assistant.steps = (assistant.steps || []).filter(step => !ids.has(step.id));
  if (!assistant.steps.length) delete assistant.steps;
  const users = queue.map(item => item.user),
    quote = users.length === 1 ? users[0].quote || null : null,
    contents = users.map(u => (!quote && u.quote ? quotedText(u) : u.content));
  // 没另起成的那条路：补言放回案上（这一答没写完，或目录正退回、此刻写下的会被盖掉）
  const putBack = () => putSupplementsBack(conversation, users);
  if (assistant.status === "complete") {
    // 正退回目录的，这一答另起写下的会被退回盖掉：与另外两处开一答的入口一样先看一句（见 80-checkpoint.js 的 rewindingOver）
    if (rewindingOver(conversation)) {
      putBack();
      return mail();
    }
    /** @type {Message} */
    const user = {
      id: uid(),
      role: "user",
      content: contents.filter(Boolean).join("\n\n"),
      timestamp: now(),
      attachments: users.flatMap(u => u.attachments || []),
      ...(quote ? { quote } : {})
    };
    setTimeout(async () => {
      const live = () => store.conversations.find(item => item.id === conversation.id);
      // 认领前后都核对路径：删除不复活，换版、同步换对象或另一答开工也不能再往旧路径写。
      const ready = () =>
        live() === conversation &&
        conversation.messages.at(-1) === assistant &&
        !requestJob(conversation.id) &&
        !runningElsewhere(conversation.id) &&
        !rewindingOver(conversation);
      const started = await preparing(async () => {
        if (!ready() || !(await claimTurn(conversation, { quiet: true })) || !ready()) return false;
        void startTurn(conversation, user, profile, { follow: false });
        return true;
      });
      if (!started && live()) {
        putBack();
        saveStore();
      }
    }, 0);
    mail();
    return true;
  }
  putBack();
  return mail();
}
function titleFrom(text, attachments) {
  // 按码点截：截在 emoji 中间会留下半个字
  const chars = [...(text || t`关于 ${attachments[0]?.name || t("附件")}`).replace(/\s+/g, " ").trim()];
  return chars.slice(0, 28).join("") + (chars.length > 28 ? "…" : "");
}
// ---------- 停：一处收口 ----------
// 停下一件作答（主答，或 key 为 side:… 的旁注）：撤下作业、中止，还在写的那条记成已停止、没跑完的步骤收束
function haltJob(key, job) {
  if (requestJobs.get(key) === job) requestJobs.delete(key);
  job.controller.abort();
  const conversation = store.conversations.find(item => item.id === (job.conversationId || key)),
    messages = job.threadId ? conversation?.threads?.find(t => t.id === job.threadId)?.messages : conversation?.messages,
    assistant =
      messages?.find(message => message.id === job.assistantId) ||
      (job.threadId ? null : [...(messages || [])].reverse().find(message => message.status === "streaming"));
  if (assistant?.status === "streaming") {
    assistant.status = "stopped";
    settleSteps(assistant, "已止");
  }
  if (conversation) markDirty(conversation.id);
}
// 停下一段对话：主答连同后台的帮手（帮手停了不回报，也就不再叫醒谁）。「止」只停生成，不碰候：后台指令照跑、结束照样叫醒，
// 约好的时刻照旧——之前挂的事与眼前这一答无关，要撤跟模型说，它自己撤才心里有数。
// removing：对话要删了——旁注也停，候连进程收掉（见 releaseBackground）
function haltConversation(id, { removing = false } = {}) {
  stopCrew(id);
  const conversation = store.conversations.find(item => item.id === id);
  if (conversation && removing) releaseBackground(conversation, everyMessage(conversation));
  for (const [key, job] of [...requestJobs]) if (key === id || (removing && job.conversationId === id)) haltJob(key, job);
}
// 输入区那方印上的「止」
function stopGeneration(id = currentId) {
  haltConversation(id);
  saveStore();
  renderHistory();
  renderSendButtons();
}
// 清空全部对话之前
function stopAllGenerations() {
  for (const conversation of store.conversations) haltConversation(conversation.id, { removing: true });
}
