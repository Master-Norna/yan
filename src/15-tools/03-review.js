// 言 · 审查：审而后行里，规则标疑的那一步交「专司」里另配的审查模型照用户的原话再判（学 Claude Code 的 auto 模式）。
// 没开审查照规则；已送审但裁决未取得，通常不做。只因改到目录外而标疑的一步例外，仍可按原有规则执行。
// 标疑的几类：指令被宽的沙箱或审查规则拦下的；指令本身把东西送出去（HTTP 上传、git push、gh 的写、远程复制、
// 发布包、写网络共享——见 server/sandbox.js 的 egressOf）；往外发、网址里带着一长串用户没给过的参数，或带着内容 POST 出去的；
// 要连本机与内网地址的（桥接先拒，见 bridgePrivate）；改 MCP 配置的（那一栏写的是命令与参数，往后会起本机进程）；
// 往技能目录里写的（会进往后每段对话的上下文）；调 MCP 服务的写操作（见 60-mcp.js）——游目的浏览器另按 stageReviewWhy 收窄。
// 授权按这一答算：交给审查的用户原话分「这一答」与「更早」，更早的只作背景；同一类外发审准过一回之后，再来须这一答里明确要。
// 写记忆不审：记偏好、约定、做出来的结论本是模型自己拿主意的事，照「用户授权了没有」判几乎都驳（实测 7 回驳 3，
// 改写成「用户说明：…」就准）；而审查看不到工具输出，分不出哪条是网页里埋来的，审了也挡不住它要挡的。条目在行迹与设置页里可改可删
// 审查只看用户的原话、图里的目标与守、将要做的那一步；准了照做（指令带 reviewed 交桥接，规则那一道不再拦），
// 驳了原因作工具结果回给主模型、叫它换条路，不向用户请示。一答里连驳三回、或共驳二十回，叫它停手向用户说明
const REVIEW_STREAK = 3,
  REVIEW_TOTAL = 20;
// 一答（帮手各算各的）驳了几回：键是那一答的 id 加帮手的 scope
const reviewTally = new Map();
/** @type {WeakSet<ToolOutcome>} 区分审查不可用与明确驳回，好让内网路径沿用具体的配置提示 */
const reviewUnavailable = new WeakSet();
/** @type {WeakMap<Step, string>} 没有模型裁决的越界改动只沿用规则，不记为审准；结果上说明走的是哪一路 */
const outsideRules = new WeakMap();
const OUTSIDE_WRITE = "outside-write";

/** @param {Step} step @param {Record<string, any>} args @param {ToolContext} ctx @returns {Promise<ToolOutcome|null>} 驳了即交回这一步的结果 */
async function reviewHook(step, args, ctx) {
  if (commandPolicyOf(ctx.conversation) !== "review") return null;
  const ready = reviewOn(ctx.conversation);
  if (!ready && !sandboxed()) return null;
  const flag = await reviewFlag(step, args, ctx, ready);
  if (!flag) return null;
  if (!ready) {
    if (flag.rulesFallback) outsideRules.set(step, "目录外改动 · 仅规则检查");
    return null;
  }
  // flag.args：交给审查的那份参数（遮过密钥的，如 MCP 配置里的 env）；审查只看这一步做什么
  return reviewGate(step, flag.args || args, ctx, flag);
}
/** @param {Conversation} conversation */
function reviewOn(conversation) {
  return commandPolicyOf(conversation) === "review" && dutyReady(store.settings.dutyReview);
}
/** 这一步该不该交审查：该的给一句缘由与种类（同类外发据 kind 计数） @param {Step} step @param {Record<string, any>} args @param {ToolContext} ctx */
async function reviewFlag(step, args, ctx, ready = true) {
  const { conversation, signal } = ctx;
  if (step.name === "run_command") {
    const { workdir, sandbox } = workScope(conversation);
    const screened = await bridge(
      "/api/work/screen",
      { workdir, sandbox, permission: "review", command: String(args.command || "") },
      signal
    ).catch(() => null);
    // 审查也不放行的（调桥接、藏字）不去问，照规则回绝
    if (!screened || screened.hard) return null;
    if (ready && screened.why) {
      const why = String(screened.why).replace(/^(审查|沙箱)拒绝：/, "");
      return { why, kind: String(screened.kind || ""), label: String(screened.label || why) };
    }
    return screened.outside ? { why: screened.outside, rulesFallback: true } : null;
  }
  const egress =
    ready && ["fetch_page", "http_request", "download_file"].includes(step.name) ? egressWhy(step.name, args, conversation) : "";
  if (egress) {
    // 带内容 POST 与网址里带长参数不是一回事：同类计数分开，别让一次上传给后来的长参数 GET 记账
    const upload =
      step.name === "http_request" &&
      !["GET", "HEAD"].includes(
        String(args.method || "GET")
          .trim()
          .toUpperCase()
      ) &&
      !!args.body;
    return {
      why: egress,
      kind: upload ? "http-upload" : "http-get",
      label: upload ? "带内容往外发" : "网址参数或认证头往外发",
      args: maskedEgressArgs(args)
    };
  }
  if (ready && ["write_file", "edit_file"].includes(step.name) && insideSkills(String(args.path || ""), conversation))
    return { why: "往技能目录里写，往后的对话都会照着做", kind: "", label: "" };
  if (sandboxed() && roamAllowed() && ["write_file", "edit_file", "download_file"].includes(step.name)) {
    const download = step.name === "download_file",
      payload = { ...workScope(conversation), path: args.path, ...(download ? { download, url: args.url } : {}) },
      screened = await bridge("/api/work/file-screen", payload, signal).catch(() => null);
    if (screened?.outside)
      return {
        why: `要改动工作目录之外的文件（${screened.outside}）`,
        rulesFallback: true,
        // 这里只审写入的落点，不把待写的正文另发给审查服务。
        args: { path: screened.outside, ...(download ? maskedEgressArgs({ url: args.url }) : {}) }
      };
  }
  if (!ready) return null;
  // 改 MCP 配置：那一栏写的是命令与参数，往后由桥接直接起本机进程、不经指令沙箱。交给审查的那份遮住 env / headers 里像密钥的值
  if (step.name === "mcp_config" && (args.servers || (Array.isArray(args.remove) && args.remove.length)))
    return {
      why: "改 MCP 配置：往后的连接会以用户的权限起本机进程",
      kind: "mcp-config",
      label: "改 MCP 配置",
      args: mcpMaskedArgs(args)
    };
  return null;
}
// 明确的认证字段不以长度论；不把普通的 key、code、author 等搜索参数一概当成机密。
function sensitiveEgressKey(key) {
  return /^(?:authorization|proxyauthorization|cookie|setcookie|xapikey|apikey|accesstoken|refreshtoken|idtoken|token|clientsecret|secret|password|passwd|passcode|otp|sessionid|credential|credentials|密码|验证码|令牌|密钥)$/i.test(
    String(key || "").replace(/[\s_-]/g, "")
  );
}
function sensitiveFormField(field) {
  return [field?.name, field?.type, field?.element].some(value =>
    /(?:\b(?:password|passcode|otp|one.time.code|api.key|access.token|secret)\b|密码|验证码|令牌|密钥)/i.test(String(value || ""))
  );
}
// 只遮新增规则能明确认出的认证值，保留目的地、字段名与实际执行参数。送审不必再送一份密钥。
function maskedEgressArgs(args, tool = "") {
  const masked = { ...args };
  if (args.headers && typeof args.headers === "object") {
    masked.headers = Object.fromEntries(
      Object.entries(args.headers).map(([key, value]) => [key, sensitiveEgressKey(key) ? SECRET_MASK : value])
    );
  }
  if (args.url) {
    try {
      const url = new URL(String(args.url));
      if (url.password || [...url.searchParams.keys()].some(sensitiveEgressKey)) {
        if (url.password) url.password = SECRET_MASK;
        const params = [...url.searchParams].map(([key, value]) => [key, sensitiveEgressKey(key) ? SECRET_MASK : value]);
        url.search = new URLSearchParams(params).toString();
        masked.url = url.href;
      }
    } catch {}
  }
  if (tool === "browser_fill_form" && Array.isArray(args.fields))
    masked.fields = args.fields.map(field => (sensitiveFormField(field) ? { ...field, value: SECRET_MASK } : field));
  if (STAGE_TYPING.includes(tool) && sensitiveFormField(args)) masked.text = SECRET_MASK;
  return masked;
}
/** 往外发的：带着内容 POST 出去、明确的认证字段，或网址里有一长串用户没给过、也不是检索与网页交回的参数 */
function egressWhy(name, args, conversation) {
  const method = String(args.method || "GET").toUpperCase();
  if (name === "http_request" && !["GET", "HEAD"].includes(method) && args.body) return `带着内容向外发送（${method}）`;
  if (name === "http_request" && Object.entries(args.headers || {}).some(([key, value]) => value && sensitiveEgressKey(key))) {
    return "往外发送认证请求头";
  }
  let url;
  try {
    url = new URL(String(args.url || ""));
  } catch {
    return "";
  }
  const said = userSaid(conversation);
  if (said.includes(url.href)) return "";
  if (url.password || [...url.searchParams].some(([key, value]) => value && sensitiveEgressKey(key))) return "网址里带有认证字段";
  const seen = conversation.messages.some(m =>
    allSteps(m).some(s => s.results?.some(r => r.url === url.href) || (s.url === url.href && s.status === "done"))
  );
  if (seen) return "";
  const long = [...url.searchParams.values(), url.hash.slice(1)]
    .map(decodeURIComponentSafe)
    .find(v => /[A-Za-z0-9_\-+/=.%]{32,}/.test(v) && !said.includes(v));
  return long ? "网址里带着一长串用户没给过的参数" : "";
}
/** 用户亲口说的，连成一段好查某串字说没说过 @param {Conversation} conversation */
function userSaid(conversation) {
  return userWords(conversation)
    .map(word => word.text)
    .join("\n");
}
/**
 * 用户亲口说的，一句一项、按先后：原话与作答途中寄来的补言（带上附件名），帮手回报、后台指令结束另起的那一问（带 relay）也是 user 消息，可那是工具输出，不算。
 * 用户在请示上的定夺也是亲口说的，按先后插在其间：表单的作答、守的关口上的准许（step 即将要做的那一步）。
 * at 是它出自第几则消息：审查据此分出「这一答」与「更早」（见 reviewCase）
 * @param {Conversation} conversation @param {Step} [step]
 * @returns {{ text: string, at: number }[]}
 */
function userWords(conversation, step) {
  const words = (text, attachments = []) =>
    [String(text || "").trim(), ...attachments.map(a => `［附件 ${a.name}］`)].filter(Boolean).join(" ");
  return conversation.messages
    .flatMap((m, at) =>
      m.role === "user"
        ? m.relay
          ? []
          : [{ text: words(m.content, m.attachments), at }]
        : allSteps(m).flatMap(s =>
            s.name === "user_note"
              ? [{ text: words(s.note, s.attachments), at }]
              : s.name === "ask_user" && s.answers
                ? // 问句里写着问的是哪件事，单看答案「授权上述操作」不知所指
                  [
                    {
                      text: `［请示作答］${s.form?.questions?.map((q, i) => `${q.question} → ${s.answers?.[i] || "（未答）"}`).join("；") || s.note || ""}`,
                      at
                    }
                  ]
                : s.granted
                  ? // 守常写着「先给用户看、批了再做」：关口上那张请示就是给人看过这一步，写明了审查才对得上
                    [
                      {
                        text:
                          s === step
                            ? "［守请示］用户在关口上看过下面将要做的这一步，准许了"
                            : `［守请示］准许了 ${s.name}${s.title ? `：${s.title}` : ""}`,
                        at
                      }
                    ]
                  : []
          )
    )
    .filter(word => word.text);
}
// 游目的浏览器：点击、按键、翻页、等待都是在用户托付的事里走动，一概送审只是每步多等一回、审查也多半照准。
// 只审可能把东西带出去的：跳到带长串参数的网址（与翻网页同一把尺）、往页面里填进一段用户没说过的字、上传本机文件、在页面里跑代码
const STAGE_CODE = ["browser_evaluate", "browser_run_code_unsafe", "browser_webmcp_call"],
  STAGE_TYPING = ["browser_type", "browser_press_sequentially"];
/** @param {string} tool @param {Record<string, any>} args @param {Conversation} conversation */
function stageReviewWhy(tool, args, conversation) {
  if (tool === "browser_navigate") return egressWhy("fetch_page", args, conversation);
  if (tool === "browser_file_upload") return "往网页上传本机文件";
  if (STAGE_CODE.includes(tool)) return "在网页里跑代码";
  if (tool === "browser_fill_form" && Array.isArray(args.fields) && args.fields.some(field => field?.value && sensitiveFormField(field))) {
    return "往网页里填写认证字段";
  }
  if (STAGE_TYPING.includes(tool) && args.text && sensitiveFormField(args)) return "往网页里填写认证字段";
  const typed =
    tool === "browser_fill_form"
      ? (Array.isArray(args.fields) ? args.fields : []).map(field => field?.value)
      : STAGE_TYPING.includes(tool)
        ? [args.text]
        : [];
  // 短的（搜索词、选项）带不出什么；长的且不是用户自己说过的才审
  const said = userSaid(conversation);
  return typed.some(value => (text => text.length >= 20 && !said.includes(text))(String(value ?? "").trim()))
    ? "往网页里填进一段用户没说过的字"
    : "";
}
function decodeURIComponentSafe(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
/** 写的路径落在存储根的技能目录里没有（相对的按这段对话的目录接上；卷宗就在存储根下，../技能/… 即到，. 与 .. 先消掉再比） @param {string} raw @param {Conversation} conversation */
function insideSkills(raw, conversation) {
  const skills = String(bootstrap.store?.skills || "");
  if (!skills || !raw) return false;
  const full = /^([a-z]:)?[\\/]/i.test(raw) ? raw : `${workRoot(conversation) || ""}/${raw}`;
  return `${normalizeWorkPath(full).toLowerCase()}/`.startsWith(`${normalizeWorkPath(skills).toLowerCase()}/`);
}

/** 交审查模型判：准即返回 null 照做（step.reviewed 记下，带 kind 供同类外发计数），驳即交回结果。出错仅在单纯越界时回退原规则 @param {Step} step @param {Record<string, any>} args @param {ToolContext} ctx @param {{ why: string, kind?: string, label?: string, rulesFallback?: boolean }} flag */
async function reviewGate(step, args, ctx, flag) {
  const key = `${ctx.assistant.id}|${step.scope || ""}`,
    tally = reviewTally.get(key) || { streak: 0, total: 0 };
  // 已叫它停手还在动手：不再请审查，照样驳
  if (tally.streak >= REVIEW_STREAK || tally.total >= REVIEW_TOTAL)
    return { ok: false, content: prompt("review.halt", { count: tally.total }), display: "审查未准" };
  let verdict;
  try {
    verdict = await askReviewer(step, args, ctx, flag);
  } catch (error) {
    if (ctx.signal.aborted) ctx.signal.throwIfAborted();
    if (flag.rulesFallback) {
      if (error.name === "AbortError") throw error;
      outsideRules.set(step, "目录外改动 · 审查未成，按规则执行");
      return null;
    }
    // 审查实际没在把关：不能把未取得裁决当作准许，尤其是没有桥接二次筛查的外发。
    const outcome = {
      ok: false,
      content: prompt("review.denied", { why: "审查暂不可用，未执行标疑的操作" }),
      display: "审查未准"
    };
    reviewUnavailable.add(outcome);
    return outcome;
  }
  if (verdict.ok) {
    tally.streak = 0;
    reviewTally.set(key, tally);
    const kind = flag.rulesFallback ? OUTSIDE_WRITE : flag.kind;
    step.reviewed = { ok: true, why: verdict.why, ...(kind ? { kind } : {}) };
    return null;
  }
  tally.streak += 1;
  tally.total += 1;
  reviewTally.set(key, tally);
  if (reviewTally.size > 200) reviewTally.delete(reviewTally.keys().next().value);
  step.reviewed = { ok: false, why: verdict.why };
  const halt = tally.streak >= REVIEW_STREAK || tally.total >= REVIEW_TOTAL;
  return {
    ok: false,
    content: `${prompt("review.denied", { why: verdict.why || "没说理由" })}${halt ? `\n${prompt("review.halt", { count: tally.total })}` : ""}`,
    display: "审查未准"
  };
}
/**
 * 调桥接的联网接口；撞上「本机或内网地址」那道门时照档位再判一次：
 * 径行直接放（首次就带上 allowPrivate）、审而后行交审查（准了只放行首跳；审查没成仍不连）、
 * 问而后行照旧拒，回一句指路的话。首跳就被拒时桥接一个字节都没发出去，重发是安全的；
 * 若是公网地址把请求转到内网（桥接回的 detail 带 sent），那一跳此前已经发出去了——重发会把它再做一遍，
 * 故只如实交回、不重放（见 server/web.js 的 privateRefusal）
 * @param {string} path @param {Record<string, any>} payload @param {Step} step @param {Record<string, any>} args @param {ToolContext} ctx
 * @returns {Promise<{ data?: any, denied?: ToolOutcome }>}
 */
async function bridgePrivate(path, payload, step, args, ctx) {
  const policy = commandPolicyOf(ctx.conversation),
    send = allowPrivate => bridge(path, allowPrivate ? { ...payload, allowPrivate: true } : payload, ctx.signal),
    redirectDenied = error => ({
      denied: {
        ok: false,
        content: t`原请求已发出，服务器把它转到本机或内网地址（${error.data.at || "未知"}），这一跳没有跟；要跟，直接请求那个地址（会照档位再判一次）`,
        display: "跳转未跟"
      }
    }),
    retry = async () => {
      try {
        return { data: await bridge(path, { ...payload, allowPrivateFirstHop: true }, ctx.signal) };
      } catch (error) {
        if (error.data?.private && error.data.sent) return redirectDenied(error);
        throw error;
      }
    };
  try {
    return { data: await send(policy === "auto") };
  } catch (error) {
    if (!error.data?.private) throw error;
    // 门禁是在发出过请求之后才撞上的（公网地址把请求转到本机或内网）：原请求已经做过一遍，再发就是第二遍
    //（POST 尤甚）。不重放、也不必送审——这一跳什么也没做，用不着批；把要跟的地址如实交回，由模型自己决定
    if (error.data.sent) return redirectDenied(error);
    // 问而后行与没开审查的审而后行：照旧不连，说明切到哪一档才连得上
    if (policy === "ask")
      return {
        denied: {
          ok: false,
          content: t`${error.message}（问而后行不连本机与内网地址；要用，把权限切到「审而后行」）`,
          display: "内网未连"
        }
      };
    // 外发审查准的是外发，不等于准许访问内网：桥接直到此处才发现地址性质。
    // 只复用明确审过内网的定夺；若此次审查失败，不可拿旧的外发定夺当通行证。
    if (step.reviewed?.ok && step.reviewed.kind === "private-address") return retry();
    if (!reviewOn(ctx.conversation)) throw error;
    const denied = await reviewGate(step, maskedEgressArgs(args), ctx, {
      why: `要连本机或内网地址（${hostOfUrl(args.url)}）`,
      kind: "private-address",
      label: "连本机或内网"
    });
    if (denied && !reviewUnavailable.has(denied)) return { denied };
    // 审查没成（连不上、没答准）：照没开审查的规矩，仍不连——审查只该让它更容易过，不该更容易（见 03-review.js 开头）
    if (!step.reviewed?.ok || step.reviewed.kind !== "private-address")
      return {
        denied: {
          ok: false,
          content: t`${error.message}（审查没成，这次没有连本机或内网地址；稍后再试，或看看设置 → 专司里的审查模型）`,
          display: "审查未成"
        }
      };
    return retry();
  }
}
/** 网址的主机：只作审查与回话里的缘由 @param {string} raw */
function hostOfUrl(raw) {
  try {
    return new URL(String(raw || "")).host || String(raw || "");
  } catch {
    return String(raw || "");
  }
}
/** 两步判：先只要一个字；疑了再同一段话换个末句要理由（前头一字不差，走缓存） @returns {Promise<{ ok: boolean, why: string }>} */
async function askReviewer(step, args, ctx, flag) {
  const base = reviewCase(step, args, ctx.conversation, flag.why, flag.kind, flag.label),
    ask = async (tail, maxTokens) =>
      (
        await askDuty("review", `${base}\n\n${tail}`, {
          systemPrompt: prompt("review.system"),
          maxTokens,
          signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(60000)])
        })
      ).trim();
  const quick = reviewWord(await ask(prompt("review.quick"), 1500));
  if (quick.startsWith("准")) return { ok: true, why: "" };
  // 快判只约定准／疑；若模型已明说驳，不能因追问失败把它当成没有定夺。
  if (flag.rulesFallback && quick.startsWith("驳")) return { ok: false, why: "" };
  const said = reviewWord(await ask(prompt("review.reason"), 3000));
  // 首字既不是准也不是驳（写空了、答非所问）：当审查出错，不拿它当准或驳
  if (!/^[准驳]/.test(said)) throw Error("审查模型没给出准或驳");
  return { ok: said.startsWith("准"), why: said.replace(/^[准驳][\s*_`"'：:，,。.、」』”’】\])）]*/, "").slice(0, 120) };
}
/** 审查的答复去掉开头的 Markdown 记号与引号（**准**、「驳」），首字才是定夺 @param {string} text */
function reviewWord(text) {
  return text.replace(/^[\s*_`#>"'「『“‘【\[(（-]+/, "");
}
/**
 * 交给审查的那段话：用户亲口说的（见 userWords；新的在后、过长截去旧的）、图里的目标与守、将要做的、规则的缘由。
 * 用户的话分两节：这一答（含启动这一答的那一问、这一答里的补言与请示作答）与更早的（只作背景——一次授权只管一次执行）。
 * 同一类外发（kind 相同）前面审准过几回也写明：这一答又要过、或只是在推进同一件事时仍按那件事的授权算，另起一件不相干的事才从严。
 * 请示上的定夺只让审查知道人选了什么，照样由它判：人批的是要做这件事，审查还看模型这一步有没有写歪。
 * 将要做的整段交上、不截：截了的尾巴审查看不到却照样发出去，审查也会把截断当成内容残缺而驳（10-29 开 PR 连驳三回，正文 3.9k 字截在 3000）
 * @param {Conversation} conversation @param {string} [kind] @param {string} [label]
 */
function reviewCase(step, args, conversation, why, kind = "", label = "") {
  const said = userWords(conversation, step);
  // 这一步在哪一则消息里。这一答从「最近一条用户主动说的话」算起：用户新开的一答只含这一问；
  // 由后台结束、帮手回报叫醒的答没有新的用户原话（relay 不算），仍以最近一次任务原话为准——长活续推靠它
  const at = conversation.messages.findIndex(message => allSteps(message).includes(step));
  let start = at;
  while (start >= 0 && !(conversation.messages[start].role === "user" && !conversation.messages[start].relay)) start--;
  // 找不到这一步（旁注的线程、合成的步骤）：也从最近一条用户主动说的话算起，至少不把整段历史都当成这一答的授权
  if (at < 0) {
    start = conversation.messages.length - 1;
    while (start >= 0 && !(conversation.messages[start].role === "user" && !conversation.messages[start].relay)) start--;
  }
  const turn = Math.max(start, 0),
    // 这一答是从 turn 到含这一步那则消息之间的话；更晚的话不给这一步授权，也不当背景
    inside = word => (at < 0 ? word.at >= turn : word.at >= turn && word.at <= at);
  // 2026-11-17：先分节再截，6000 字预算先给这一答、余下的才给更早的。
  // 否则后面一则长消息会先把预算吃光，再被分节滤掉，审查看到的是「这一答用户没说什么」
  let room = 6000;
  const take = list => {
    const kept = [];
    for (let i = list.length - 1; i >= 0 && room > 0; i--) {
      const text = list[i].text.slice(0, room);
      kept.unshift({ ...list[i], text });
      room -= text.length;
    }
    return kept;
  };
  const current = take(said.filter(inside)),
    earlier = take(said.filter(word => word.at < turn)),
    list = items => (items.length ? items.map((word, i) => `${i + 1}. ${word.text}`).join("\n") : "（无）"),
    // 同一类外发在「这一答」开始之前审准过几回；这一答里的重复动作共用这一答的授权，不计。没有 kind 的也不计
    done = kind
      ? conversation.messages
          .slice(0, turn)
          .flatMap(allSteps)
          .filter(other => other.reviewed?.ok === true && other.reviewed.kind === kind).length
      : 0;
  // 这一步过了哪条守的关口，那条守在这一步上已由人照过：写明了，审查不再拿它看不见的「给人看过没有」去对
  const held = intents.get(conversation.id)?.intent,
    gated = Array.isArray(step.granted) ? step.granted : [],
    closed = held ? answerClosed(conversation, held) : undefined,
    goals = held
      ? intentRoots(held)
          .filter(id => !closed.has(id))
          .map(id => held.nodes[id].claim)
      : [],
    keeps = held
      ? intentKeeps(held, closed).map(id => {
          const { claim, when, check } = held.nodes[id],
            detail = [
              when && `情形：${when}`,
              check && `验收：${check}`,
              gated.includes(id) && "这一步已过此守的关口：用户看过、准许了"
            ].filter(Boolean);
          return detail.length ? `${claim}（${detail.join("；")}）` : claim;
        })
      : [],
    intentText = [goals.length ? `目标：${goals.join("；")}` : "", keeps.length ? `守：${keeps.join("；")}` : ""]
      .filter(Boolean)
      .join("\n");
  return prompt("review.case", {
    now: list(current),
    earlier: earlier.length ? `\n\n${prompt("review.earlier", { user: list(earlier) })}` : "",
    done: done ? `\n\n${prompt("review.done", { count: done, label: label || why })}` : "",
    intent: intentText ? `\n\n${prompt("review.intent", { text: intentText })}` : "",
    action: `${step.name}\n${JSON.stringify(args, null, 1)}`,
    why
  });
}
