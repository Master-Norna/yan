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
    // 帮手的内层步骤也要看：后台回报的签可能落在 sub.steps 里（见 90-delegate.js 的 resumeBackgroundReport），
    // 只看消息顶层会让同一份回报在开页续递时重复入队
    everyMessage(conversation).some(
      message =>
        message.relay?.some(relay => relay.delivery === id) ||
        allSteps(message).some(step => step.name === "relay_note" && step.status === "done" && step.relay?.delivery === id)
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
  ackingTimers = new Map();
let pendingTimerScope = null;
async function confirmTimerAck(id, item, scope) {
  const samePending = () => bootstrap.store === scope && pendingTimerScope === scope && pendingTimers.get(id) === item;
  // 两趟可以拿到同一份快照；等上一件的回话时，这一件可能已经由另一趟确认。
  if (!samePending() || ackingTimers.has(id)) return;
  const ack = {};
  ackingTimers.set(id, ack);
  try {
    if ((await ackTimer(id)) && samePending()) pendingTimers.delete(id);
  } finally {
    // 换根后同一投递号可再次在途，旧请求只收自己的标记。
    if (ackingTimers.get(id) === ack) ackingTimers.delete(id);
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
      await confirmTimerAck(id, item, scope);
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
        else if (timerReportSaved(item.to, id)) await confirmTimerAck(id, item, scope);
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
      // 整段对话是别处新开的，沿用全量同步把它接进来；已知的对话在认领后只补读目标。
      if (mine.some(item => !store.conversations.some(c => c.id === item.to))) await syncChatsWithDisk();
      if (bootstrap.store !== scope) continue;
      for (let item of mine) {
        let conversation = store.conversations.find(c => c.id === item.to);
        if (conversation && !(await claimTurn(conversation, { quiet: true }))) {
          skip.push(item.id);
          continue;
        }
        if (bootstrap.store !== scope) break;
        // 上一次领取者可能已经落盘、只差确认就关页了。正由本页写的对话则不换对象。
        let disk;
        if (!busyHere(item.to)) {
          disk = await followConversations([item.to], []);
          if (bootstrap.store !== scope) break;
          if (!disk || disk.skipped || !chatsOnline() || remoteBusy.has(item.to)) {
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
        const delivery = taken.find(entry => entry.id === item.id && entry.to === item.to);
        if (!delivery) continue;
        // The claim response, not the earlier poll, is authoritative for the delivery.
        item = delivery;
        conversation = store.conversations.find(c => c.id === item.to);
        const step = conversation && timerStepOf(conversation, item.timer);
        // 领取回话等待期间可能已换页接手；失去租约时也不能代另一页确认。
        if (!chatsOnline() || remoteBusy.has(item.to)) continue;
        if (timerReportSaved(item.to, item.id)) {
          await ackTimer(item.id);
          continue;
        }
        // 已换下的步骤在眼前找不到也不能拿来确认：撤约尚未回话，到点正本暂留在桥接。
        if (timerRetiring(item.to, item.timer.step || step?.id)) {
          skip.push(item.id);
          continue;
        }
        // 只有这一次定向读的正本能佐证撤约；内存没找到步骤不等于已换下。
        // 整段不见而又没有墓碑时，仍须全量读齐（定向读只找标准文件名）。
        const saved = disk?.items.find(entry => entry.id === item.to),
          diskStep = saved && timerStepOf(saved.conversation, item.timer),
          stopped = !step || step.timer?.state === "stopped",
          dead =
            disk &&
            stopped &&
            (saved
              ? saved.savedAt >= (chatDiskStamps.get(item.to) || 0) && (!diskStep || diskStep.timer?.state === "stopped")
              : Number(disk.deleted?.[item.to]) > (chatStamps.get(item.to) || 0) || (!conversation && chatsLoaded && !chatsSkipped));
        if (dead) {
          await ackTimer(item.id);
          continue;
        }
        if (stopped || diskStep?.timer?.state === "stopped") continue;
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

/** @param {{ id?: string, to: string, timer: { id: string, step?: string, created?: number, note: string, due: number, late: number, every?: number, next?: number } }} fired */
function deliverTimer({ id, to, timer }) {
  const conversation = store.conversations.find(c => c.id === to),
    step = conversation && timerStepOf(conversation, timer);
  // 对话已删、挂它的那一答已换下、或已取消：不叫
  if (!step || step.timer?.state === "stopped" || timerRetiring(to, step.id)) return;
  if (timer.next) {
    step.timer.due = Math.max(step.timer.due, timer.next);
    markDirty(conversation.id);
    renderClepsydra();
  } else {
    // 一次约到点已从约簿移走，开页可能先标未恢复；收到明确指向这一步的投递即可纠正。
    settleTimer(step, "done", null, timer.step ? timer.step === step.id : timerCreationMatches(step, timer));
  }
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
