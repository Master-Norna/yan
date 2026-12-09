// 言 · 候 · 等时刻：模型约好几点叫醒自己（隔一阵再叫亦可）。与后台指令同是「候」，只是叫醒的条件是时刻到、不是进程结束：
// 时刻记在桥接（存储根/候/约.json，见 server/timers.js），不占进程，桥接重启后照旧、错过的补叫；到点时交给页面（见 14-chat-engine/75-timers.js），
// 照回报的路子叫醒它。看与取消同后台指令，走 check_command。「止」不碰它；重答、删对话时挂它的那一步没了，才一并取消（见 releaseBackground）
// 只走自动撤约的按步入口；拿到发约回执时才能附上无步骤旧约的核对凭据。
/** @param {string} to @param {string} step @param {Step["timer"]} [timer] */
function timerCancelTarget(to, step, timer) {
  return { to, step, ...(timer?.id && Number.isFinite(timer.created) ? { legacy: { id: timer.id, created: timer.created } } : {}) };
}

defineTool({
  name: "set_timer",
  group: "work",
  label: t("定时"),
  offer: ctx => ctx.files,
  mainOnly: true,
  sideEffect: true,
  // 编号带给下一问：正文里没写出编号，下一问也认得「刚才那个定时」，看与取消都凭它
  digest: step =>
    step.timer
      ? t`定时 ${step.timer.id} · ${clockText(step.timer.due)} → ${String(step.title || "").slice(0, 80)}`
      : `set_timer → ${step.result || step.status}`,
  async run(step, args, { conversation, signal }) {
    const note = String(args.note || "").trim(),
      every = Math.round(Number(args.every) * 1000) || 0,
      when = timerDue(args);
    if (!note) return { ok: false, content: t("note 为空：写上到时给自己的话"), display: "缺 note" };
    if ("error" in when) return { ok: false, content: when.error, display: "时刻无效" };
    step.title = step.gist = note;
    let timer;
    try {
      timer = await storeBridge("/api/timer/set", { to: conversation.id, step: step.id, note, due: when.due, every }, signal);
    } catch (error) {
      // 回执没到手（点停止、断线）：桥接可能已经记下这一约。补一句按对话与步骤撤，免得留下谁也撤不掉的孤约。
      // 不带这一答的 signal（它已经中止了，这句仍要发得出去），也不等它回话：桥接要是卡着不回，等下去就把这一答的
      // 收尾一并拖住——收尾不落，续写便一直等在那儿（见 20-stream.js 的 replySettlements）。自己半分钟作罢，
      // 真卡死时这一笔总线占位也随之中止
      void storeBridge("/api/timer/cancel", timerCancelTarget(conversation.id, step.id), AbortSignal.timeout(30000)).catch(() => {});
      throw error;
    }
    step.timer = { id: timer.id, due: timer.due, ...(every ? { every } : {}), state: "waiting", created: timer.created };
    renderClepsydra();
    return {
      ok: true,
      content: prompt("work.timerSet", {
        id: timer.id,
        due: clockText(timer.due),
        left: spanText(timer.due - Date.now()),
        every: every ? prompt("work.timerEvery", { every: spanText(every) }) : ""
      }),
      display: `${timer.id} · ${dueLabel(timer.due)}`
    };
  }
});
// at（本地时刻：2026-10-31 09:00，或只写 09:00 即下一个这个钟点）与 after（秒）给一个
/** @returns {{ due: number } | { error: string }} */
function timerDue(args) {
  const after = Number(args.after);
  if (after > 0) return { due: Date.now() + Math.round(after * 1000) };
  const text = String(args.at || "").trim();
  if (!text) return { error: t("at 与 after 给一个：at 是本地时刻（2026-10-31 09:00，或 09:00 即下一个这个钟点），after 是秒数") };
  const full = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/),
    clock = text.match(/^(\d{1,2}):(\d{2})$/),
    dayOnly = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/),
    zoned = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i),
    // 日子是不是真的存在：2 月 29 日只在闰年、4 月没有 31 日。按写下的年月日拼回 UTC 逐项对，
    // 不给 Date 进位的机会；带时区的写法也走这里（Date.parse 自己同样会把 2027-02-29 挪到 3 月 1 日）。
    realDay = (year, month, date) => {
      const probe = new Date(Date.UTC(year, month - 1, date));
      return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === date;
    };
  let due = NaN;
  if (full) {
    // Date 会把不存在的日子与越界的时分悄悄挪到别处（2027-02-29 变成 3 月 1 日、09:99 变成 10:39）：
    // 照写下的字段拼，再逐项核对回去。挪过一格就不收——宁可回错，也不能约成另一个时刻。
    const [year, month, date, hour, minute, second] = [+full[1], +full[2] - 1, +full[3], +full[4], +full[5], +(full[6] || 0)],
      at = new Date(year, month, date, hour, minute, second);
    if (
      at.getFullYear() !== year ||
      at.getMonth() !== month ||
      at.getDate() !== date ||
      at.getHours() !== hour ||
      at.getMinutes() !== minute ||
      at.getSeconds() !== second
    )
      return { error: t`没有这个时刻：${text}（查一下年月日与时分数）` };
    due = at.getTime();
  } else if (dayOnly) {
    const [year, month, date] = [+dayOnly[1], +dayOnly[2], +dayOnly[3]];
    if (!realDay(year, month, date)) return { error: t`没有这个时刻：${text}（查一下年月日与时分数）` };
    due = new Date(year, month - 1, date, 0, 0, 0).getTime();
  } else if (clock) {
    if (+clock[1] > 23 || +clock[2] > 59) return { error: t`没有这个时刻：${text}（时 0–23，分 0–59）` };
    const hour = +clock[1],
      minute = +clock[2],
      now = new Date(),
      [year, month, date] = [now.getFullYear(), now.getMonth(), now.getDate()],
      matches = day => day.getHours() === hour && day.getMinutes() === minute;
    let day = new Date(year, month, date, hour, minute);
    // 若今日遇到夏令时缺口，用原钟点和现在比，不用 Date 自动挪过的时刻。
    const passed = matches(day) ? day.getTime() <= now.getTime() : now.getHours() * 60 + now.getMinutes() >= hour * 60 + minute;
    if (passed) day = new Date(year, month, date + 1, hour, minute);
    if (!matches(day)) return { error: t`没有这个时刻：${text}（查一下年月日与时分数）` };
    due = day.getTime();
  } else if (zoned) {
    if (!realDay(+zoned[1], +zoned[2], +zoned[3])) return { error: t`没有这个时刻：${text}（查一下年月日与时分数）` };
    // ISO 把 24:00 认作当日末，Date.parse 会把它挪到次日 00:00；本地写法却只收 0–23 点。
    // 只留一条口径：时 0–23、分秒 0–59，带不带时区都一样，别让同一句「24:00」两种写法两种结果。
    if (+zoned[4] > 23 || +zoned[5] > 59 || +(zoned[6] || 0) > 59) return { error: t`没有这个时刻：${text}（时 0–23，分 0–59）` };
    due = Date.parse(text);
  }
  // 其余写法不再交给 Date.parse：各家引擎对非 ISO 的写法各认一套，认出来的日子还会悄悄进位。
  // 认不得就明说要哪一种，别猜。

  if (!Number.isFinite(due)) return { error: t`读不懂这个时刻：${text}（写成 2026-10-31 09:00 或 09:00）` };
  if (due <= Date.now()) return { error: t`${clockText(due)} 已经过了（现在是 ${clockText(Date.now())}）` };
  return { due };
}
const pad2 = n => String(n).padStart(2, "0");
/** 给模型看的时刻：2026-10-31 09:00 */
function clockText(ms) {
  const d = new Date(ms);
  return `${localDay(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
/** 给人看的几时到：今天写钟点，明天写「明」，再远写月日 */
function dueLabel(ms) {
  const d = new Date(ms),
    hm = `${d.getHours()}:${pad2(d.getMinutes())}`,
    days = Math.round((new Date(ms).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86400000);
  return days <= 0 ? hm : days === 1 ? t`明 ${hm}` : t`${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}
// 无步骤的旧约只有在约簿的建约时间也吻合时，才足以纠正「未恢复」。
function timerCreationMatches(step, timer) {
  return Number.isFinite(timer.created) && step.timer?.created === timer.created;
}
// 只在当前这条路上投递；回执带了步骤，就算找不到那一步也不退回去猜短号。
/** @param {Conversation} conversation @param {{ id: string, step?: string, created?: number }} timer */
function timerStepOf(conversation, timer) {
  const steps = conversation.messages.flatMap(message => message.steps || []);
  if (timer.step) return steps.find(step => step.id === timer.step && step.timer?.id === timer.id) || null;
  // 老约未带步骤，只兼容无争议的短号；没有建约凭据不认未恢复的签，别的版本也有同号时不猜。
  const matching = steps.filter(step => step.timer?.id === timer.id),
    only = matching[0];
  if (matching.length !== 1 || (only.timer.state === "missing" && !timerCreationMatches(only, timer))) return null;
  if (timer.created != null && only.timer.created != null && timer.created !== only.timer.created) return null;
  if ((conversation.forks || []).some(fork => fork.messages.some(message => message.steps?.some(step => step.timer?.id === timer.id))))
    return null;
  return only;
}
// 签上写它此刻的样子：叫过了（不再叫）、取消了、桥接那头已没有它
/** @param {Step} step @param {"done"|"stopped"|"missing"} state @param {any} assistant @param {boolean} verifiedWake */
function settleTimer(step, state, assistant = null, verifiedWake = false) {
  if (!step.timer || (step.timer.state !== "waiting" && !(verifiedWake && state === "done" && step.timer.state === "missing"))) return;
  step.timer.state = state;
  step.result = `${step.timer.id} · ${state === "missing" ? "未恢复" : state === "done" ? "已叫过" : "已取消"}`;
  const owner = assistant || store.conversations.flatMap(c => c.messages).find(m => (m.steps || []).includes(step));
  const conversation = owner && store.conversations.find(c => c.messages.includes(owner));
  if (conversation) markDirty(conversation.id);
  saveStore();
  if (owner) refreshSteps(owner);
  renderClepsydra();
}
// check_command 认到 t 开头的编号：看几时到，或 stop 取消它
async function checkTimer(step, id, stop, conversation, signal) {
  step.title = `${id}${stop ? t(" · 取消") : ""}`;
  if (stop) {
    const data = await storeBridge("/api/timer/cancel", { id, to: conversation.id }, signal);
    // 显式操作的是约簿里的号；更改本地签只认撤约的回执，没找到约时不能猜哪一步已了结。
    const started = data.found && data.timer && timerStepOf(conversation, data.timer);
    if (started) settleTimer(started, "stopped");
    return {
      ok: true,
      content: data.found ? t`${id} 已取消` : t`没有在等的 ${id}（已叫过或已取消）`,
      display: data.found ? "已取消" : "不在等"
    };
  }
  const { timers } = await storeBridge("/api/timer/list", {}, signal),
    timer = timers.find(item => item.id === id && item.to === conversation.id);
  if (!timer) {
    const backupOnly = conversation.messages.some(message =>
      message.steps?.some(step => step.timer?.id === id && step.timer.state === "missing")
    );
    return {
      ok: true,
      content: backupOnly ? t`${id} 来自备份，桥接那头没有这条约（不会叫醒）` : t`没有在等的 ${id}（已叫过或已取消）`,
      display: backupOnly ? "未恢复" : "不在等"
    };
  }
  return {
    ok: true,
    content: t`${id}「${timer.note}」定于 ${clockText(timer.due)}（还有 ${spanText(timer.due - Date.now())}）${timer.every ? t`，此后每 ${spanText(timer.every)} 再叫` : ""}`,
    display: dueLabel(timer.due)
  };
}
// 旧谈里同一步已经递完的回报能证明单次候叫过；周期候的上一回不能证明下一回曾经排上。
/** @param {Conversation} c */
function reportedTimerSteps(c) {
  const steps = new Set();
  /** @param {Relay} relay */
  const record = relay => {
    if (relay?.kind === "timer" && relay.ok && relay.delivery) steps.add(relay.step);
  };
  for (const m of everyMessage(c)) {
    m.relay?.forEach(record);
    for (const note of allSteps(m)) if (note.name === "relay_note" && note.status === "done") record(note.relay);
  }
  return steps;
}
// 开页时对一遍桥接那头的候：只认当前约簿里的身份和对话里实际送到的回报。
async function reconcileTimers() {
  const steps = store.conversations.flatMap(c =>
    c.messages.flatMap(m => (m.steps || []).filter(step => step.timer?.state === "waiting").map(step => ({ c, m, step })))
  );
  if (!steps.length) return;
  const { timers } = await storeBridge("/api/timer/list", {}).catch(() => ({ timers: null }));
  if (!timers) return;
  // 号只在这一本簿里唯一；簿里取出的约仍要按对话与步骤核对。
  const live = new Map(timers.map(timer => [timer.id, timer])),
    history = new Map();
  for (const { c, m, step } of steps) {
    if (timerRetiring(c.id, step.id)) continue;
    const timer = live.get(step.timer.id);
    if (timer?.to === c.id && (timer.step ? timer.step === step.id : timerStepOf(c, timer) === step)) {
      if (timer.due !== step.timer.due) step.timer.due = timer.due;
      continue;
    }
    if (!step.timer.every && !history.has(c)) history.set(c, reportedTimerSteps(c));
    const reported = !step.timer.every && history.get(c)?.has(step.id);
    settleTimer(step, reported ? "done" : "missing", m);
  }
  renderClepsydra();
}
