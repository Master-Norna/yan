// 言 · 对话引擎 · 到点叫醒：约好的时刻到了，桥接先把那一回落在 存储根/候/到点/（见 server/timers.js），这里等着、认领，
// 照回报的路子寄给那段对话（mailReport）：正作答就递进这一答，没在作答就另起一答。页面关着时在桥接那头攒着，开页即递；
// 几页同开，谁认领到谁递。那段对话别处正在答的先跳过、留给别处，桥接一分钟后空手回，那时再看一眼
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
// 投递号区别同一周期的不同次；沿用对话里的回报记录，不另建一份页面队列。
/** @param {Conversation|null|undefined} conversation @param {string} id */
function timerReportSeen(conversation, id, held = false) {
  if (!conversation) return false;
  return (
    (held && (conversation.heldReports || []).some(item => item.relay?.delivery === id)) ||
    everyMessage(conversation).some(
      message =>
        message.relay?.some(relay => relay.delivery === id) ||
        (message.steps || []).some(step => step.name === "relay_note" && step.status === "done" && step.relay?.delivery === id)
    )
  );
}
// 只有真正写入对话目录的回报才确认。待寄行迹与暂存的 heldReports 仍有被打断的窗口，不凭它们删桥接正本。
function timerReportSaved(to, id) {
  const base = chatBases.get(to);
  if (!base || !base.includes(id)) return false;
  try {
    return timerReportSeen(JSON.parse(base), id);
  } catch {
    return false;
  }
}
async function ackTimer(id) {
  const { acknowledged } = await storeBridge("/api/timer/ack", { ids: [id] });
  return Array.isArray(acknowledged) && acknowledged.includes(id);
}
const pendingTimers = new Map(),
  ackingTimers = new Set();
let pendingTimerScope = null;
async function confirmTimerAck(id, scope = pendingTimerScope) {
  if (ackingTimers.has(id)) return false;
  ackingTimers.add(id);
  try {
    if (await ackTimer(id)) {
      if (bootstrap.store === scope && pendingTimerScope === scope) pendingTimers.delete(id);
      return true;
    }
    return false;
  } finally {
    ackingTimers.delete(id);
  }
}
// 回报落盘后立即确认，不必干等下一次长等返回。
async function flushTimerAcks(targetId = "") {
  const scope = bootstrap.store;
  if (pendingTimerScope !== scope) return;
  for (const [id, item] of [...pendingTimers]) {
    if (targetId && item.to !== targetId) continue;
    if (remoteBusy.has(item.to) || !timerReportSaved(item.to, id)) continue;
    try {
      await confirmTimerAck(id, scope);
    } catch {}
    if (bootstrap.store !== scope || pendingTimerScope !== scope) break;
  }
}
async function listenTimers() {
  /** @type {string[]} */
  let skip = [];
  pendingTimerScope = bootstrap.store;
  for (;;) {
    const scope = bootstrap.store;
    try {
      if (pendingTimerScope !== scope) {
        pendingTimers.clear();
        ackingTimers.clear();
        pendingTimerScope = scope;
      }
      for (const [id, item] of [...pendingTimers]) {
        if (ackingTimers.has(id)) continue;
        if (remoteBusy.has(item.to)) pendingTimers.delete(id);
        else if (timerReportSaved(item.to, id)) await confirmTimerAck(id, scope);
        else {
          const conversation = store.conversations.find(c => c.id === item.to);
          // 回报未真正递上且本页已无作业/信件：放回原有认领流程，不能永久跳过这一回。
          if (!busyHere(item.to) && !mailbags.has(item.to) && !timerReportSeen(conversation, id, true)) pendingTimers.delete(id);
        }
        if (bootstrap.store !== scope) break;
      }
      if (bootstrap.store !== scope) continue;
      const { fired } = await storeBridge("/api/timer/wait", { skip: [...new Set([...skip, ...pendingTimers.keys()])] });
      if (bootstrap.store !== scope) continue;
      const mine = fired.filter(item => !remoteBusy.has(item.to) && !pendingTimers.has(item.id));
      skip = fired.length ? fired.filter(item => remoteBusy.has(item.to)).map(item => item.id) : [];
      if (!mine.length) continue;
      // 这页还认不出挂它的那一步（别处刚约的、这页的副本旧了，或整段对话是别处新开的）：先从目录读回再认领，
      // 不然认领了却递不出去，这一回就丢了。读回来仍没有的（那一答已换下）才照旧认领了作罢
      const unseen = mine.filter(item => !timerVisible(item));
      if (unseen.length) {
        const ids = [...new Set(unseen.map(item => item.to))];
        if (ids.every(id => store.conversations.some(c => c.id === id))) await followConversations(ids, []);
        else await syncChatsWithDisk();
      }
      if (bootstrap.store !== scope) continue;
      for (const item of mine) {
        let conversation = store.conversations.find(c => c.id === item.to);
        if (conversation && !(await claimTurn(conversation, { quiet: true }))) {
          skip.push(item.id);
          continue;
        }
        // 闲着的对话也补读正本：上一次领取者可能已经落盘、只差确认就关页了。
        if (conversation && !busyHere(item.to)) {
          await followConversations([item.to], []);
          if (bootstrap.store !== scope) break;
          if (!chatsOnline() || remoteBusy.has(item.to)) {
            skip.push(item.id);
            continue;
          }
          conversation = store.conversations.find(c => c.id === item.to);
          if (conversation && !(await claimTurn(conversation, { quiet: true }))) {
            skip.push(item.id);
            continue;
          }
        }
        if (bootstrap.store !== scope) break;
        const { fired: taken } = await storeBridge("/api/timer/take", { ids: [item.id] });
        if (bootstrap.store !== scope) break;
        if (!taken.length) continue;
        conversation = store.conversations.find(c => c.id === item.to);
        const step = conversation && timerStepOf(conversation, item.timer.id);
        // 领取回话等待期间可能已换页接手；失去租约时也不能代另一页确认。
        if (!chatsOnline() || remoteBusy.has(item.to)) continue;
        // 整段对话已读入时，步骤没了或已取消都可直接确认，不被无关对话的读取跳过卡住。
        const dead = conversation ? !step || step.timer?.state === "stopped" : chatsLoaded && !chatsSkipped;
        if (timerReportSaved(item.to, item.id) || dead) {
          await ackTimer(item.id);
          continue;
        }
        if (!step) continue;
        pendingTimers.set(item.id, item);
        if (!timerReportSeen(conversation, item.id, true)) deliverTimer(item);
      }
    } catch {
      // 桥接断了一下（重启、睡眠醒来）：稍候再等
      await new Promise(resolve => setTimeout(resolve, 5000));
    } finally {
      if (bootstrap.store !== scope) skip = [];
    }
  }
}
/** @param {{ to: string, timer: { id: string } }} fired */
function timerVisible({ to, timer }) {
  const conversation = store.conversations.find(c => c.id === to);
  return !!conversation && !!timerStepOf(conversation, timer.id);
}
/** @param {{ id?: string, to: string, timer: { id: string, step: string, note: string, due: number, late: number, every?: number, next?: number } }} fired */
function deliverTimer({ id, to, timer }) {
  const conversation = store.conversations.find(c => c.id === to),
    step = conversation && timerStepOf(conversation, timer.id);
  // 对话已删、挂它的那一答已换下、或已取消：不叫
  if (!step || step.timer?.state === "stopped") return;
  if (timer.next) {
    step.timer.due = Math.max(step.timer.due, timer.next);
    markDirty(conversation.id);
    renderClepsydra();
  } else settleTimer(step, "done");
  // 迟了一分钟以上才说（桥接那时没开、电脑睡着）：差几秒是计时的常态
  const late = timer.late >= 60000 ? timer.late : 0;
  mailReport(conversation, {
    report: prompt("work.timerDue", {
      id: timer.id,
      note: timer.note,
      due: clockText(timer.due),
      late: late ? prompt("work.timerLate", { late: spanText(late) }) : "",
      next: timer.next ? prompt("work.timerNext", { next: clockText(timer.next) }) : ""
    }),
    step,
    profile: requestJob(conversation.id)?.profile || activeProfile(conversation),
    relay: { step: step.id, title: timer.note, ok: true, kind: "timer", ...(id ? { delivery: id } : {}), ...(late ? { late } : {}) }
  });
}
