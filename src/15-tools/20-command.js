// 言 · 指令：run_command 与后台指令的 check_command。言与行都有，言里落在卷宗目录、行里落在工作目录。
// 三档权限：问而后行（只读免问）、审而后行（不请示，桥接代判放行或回绝）、径行；逐段对话设置，请示条上按「径行」即切过去
defineTool({
  name: "run_command",
  group: "work",
  label: t("运行"),
  offer: ctx => ctx.files,
  // 旁注也给，只跑明确只读的那几类（git log、Get-Content、ls……，见 isReadOnlyCommand），不请示、不转后台
  lookup: true,
  sideEffect: true,
  writes: true,
  html: workStepHtml,
  approval: commandApprovalHtml,
  digest: true,
  async run(step, args, ctx) {
    const { conversation, signal } = ctx,
      { workdir, sandbox } = workScope(conversation);
    step.title = args.command.trim();
    if (!step.title) return { ok: false, content: t("指令为空"), display: "指令为空" };
    step.readOnly = isReadOnlyCommand(step.title);
    if (ctx.lookup && !step.readOnly) return { ok: false, content: prompt("work.sideReadOnly"), display: "非只读" };
    const background = args.background === true && !ctx.lookup;
    if (background) step.background = true;
    let policy = commandPolicyOf(conversation);
    // 问而后行开着沙箱：先问一声严的沙箱会不会拦。会拦的也请示（只读的也不例外），请示条写明原因；批了这一条就出沙箱跑
    if (policy === "ask" && sandbox) {
      const screened = await bridge("/api/work/screen", { workdir, command: step.title }, signal).catch(() => null);
      step.sandboxWhy = screened?.why || undefined;
    }
    let escalated = false;
    // 守的关口刚批过这一条（见 keepHook）：不再另问，除非还要出沙箱
    if (ctx.lookup && step.sandboxWhy) return { ok: false, content: t`旁注里不出沙箱：${step.sandboxWhy}`, display: "沙箱拦下" };
    if (policy === "ask" && (!step.readOnly || step.sandboxWhy) && !(step.granted && !step.sandboxWhy)) {
      if (!(await askApproval(step, ctx))) {
        step.skipped = true;
        return { ok: false, content: prompt("assistant.declined"), display: "" };
      }
      escalated = !!step.sandboxWhy;
    }
    // 用户可能在请示条上把这一段对话切成了径行：执行前再取一次，不沿用旧档位
    policy = commandPolicyOf(conversation);
    const revoked = toolAccessDenied(step, ctx);
    if (revoked) return revoked;
    // 前台的带上 ticket：等满 timeout、或有话要递（见 releaseForeground），桥接就把它转入后台接着跑，回话里带 handedOff
    // 旁注不带：等满 timeout 就作罢，不转后台（后台结束要叫醒的是正文那一答）
    const ticket = background || ctx.lookup ? undefined : `${step.id}-${uid().slice(0, 6)}`;
    if (ticket) foregroundRuns.set(ticket, { conversation: conversation.id, scope: step.scope });
    const data = await bridge(
      "/api/work/run",
      {
        workdir,
        sandbox: sandbox && !escalated,
        permission: policy,
        // 单纯越界获准只说明模型同意落点，不豁免桥接原来的阻断规则。
        reviewed: step.reviewed?.ok === true && step.reviewed.kind !== OUTSIDE_WRITE,
        command: step.title,
        timeout: Number(args.timeout) || 120,
        background,
        ticket
      },
      signal
    ).finally(() => foregroundRuns.delete(ticket));
    const seconds = (data.durationMs / 1000).toFixed(data.durationMs < 10000 ? 1 : 0),
      took = data.durationMs < 60000 ? `${seconds}s` : spanText(data.durationMs),
      marks = `${escalated ? " · 出沙箱" : ""}${step.readOnly && policy === "ask" && !step.sandboxWhy ? " · 只读免确认" : ""}`;
    step.output = commandOutput(data);
    if (data.handedOff) {
      step.bg = { id: data.id, key: data.key, state: "running", started: Date.now() - (Number(data.durationMs) || 0) };
      watchBackground(conversation, ctx.assistant, step);
      return {
        ok: true,
        content: `${prompt(data.handedOff === "released" ? "work.bgReleased" : "work.bgWaited", { id: data.id, took })}\n--- stdout ---\n${data.stdout || t("(空)")}\n--- stderr ---\n${data.stderr || t("(空)")}`,
        display: `转入后台 ${data.id} · ${took}${marks}`
      };
    }
    if (background) {
      step.exitCode = data.exitCode ?? undefined;
      // 还在跑的：等它结束再叫醒开它的那一个——主答（这段对话），或帮手自己（帮手手上有它就睡着等，见 90-delegate.js）。
      // 已经结束、后面还有没领完的输出：留着编号与凭据，接着 check_command 领得到
      const identity = backgroundIdentity(data);
      if (identity) {
        step.bg = identity;
        if (identity.state === "running") watchBackground(conversation, ctx.assistant, step);
      }
      return {
        ok: data.running || commandRan(data),
        content: `${data.running ? prompt("work.bgStarted", { id: data.id, seconds }) : t`后台指令 ${data.id} 已结束，退出码：${data.exitCode}`}\n--- stdout ---\n${data.stdout || t("(空)")}\n--- stderr ---\n${data.stderr || t("(空)")}`,
        display: `后台 ${data.id} · ${data.running ? "进行中" : `已结束 · 退出码 ${data.exitCode}`}${marks}`
      };
    }
    step.exitCode = data.exitCode;
    return {
      ok: commandRan(data),
      content: t`退出码：${data.exitCode}，用时 ${took}\n--- stdout ---\n${data.stdout || t("(空)")}\n--- stderr ---\n${data.stderr || t("(空)")}`,
      display: `${data.exitCode === 0 ? took : `退出码 ${data.exitCode} · ${took}`}${marks}`
    };
  }
});

// 后台开出去的一条：还在跑的挂上等它结束；已经结束、输出还没领完的也留住编号与凭据——
// check_command 靠它接着领后面的输出（见 bgStepOf），但它已不会再叫，不挂唤醒
/**
 * @param {{ id?: string, key?: string, running?: boolean, more?: boolean, durationMs?: number }} data
 * @returns {{ id: string, key: string, state: "running"|"done", started: number } | null}
 */
function backgroundIdentity(data, now = Date.now()) {
  if (!data?.id || !data?.key) return null;
  const started = now - (Number(data.durationMs) || 0);
  if (data.running) return { id: data.id, key: data.key, state: "running", started };
  if (data.more) return { id: data.id, key: data.key, state: "done", started };
  return null;
}

// 指令跑完了没有，不论答的是什么：打叉只留给没跑成的（shell 起不来、等满作罢、被止）。
// 退出码是指令自己的回答——gh pr checks 还有没跑完的回 8、grep 没匹配回 1、测试不过回 1——照实写在签上、交给模型，不算这一步失败；
// 算了的话轮询一回就记一回「失败」，行迹题头跟着误报。check_command、后台结束的签一向如此
/** @param {{ exitCode: number, timedOut?: boolean, aborted?: boolean }} data */
const commandRan = data => data.exitCode !== -1 && !data.timedOut && !data.aborted;

// 看一条候：后台指令取上次之后的新输出，可顺带等一会儿，或结束它；等时刻的（t 开头）看几时到，或取消它（见 23-timer.js）。
// 跟着 run_command 走——言里也能开后台指令，开了就得看得了
defineTool({
  name: "check_command",
  group: "work",
  label: t("后台"),
  offer: ctx => ctx.files,
  html: workStepHtml,
  // 看它在跑、看几时到都只是读；结束后台、取消定时是动了手（守要能把它拦下，见 19-intent/10-store.js 的 keepHook）
  sideEffect: args => args.stop === true,
  // 查看不必留痕；结束、取消得让下一问的行迹摘要知道（「有副作用必须留痕」，函数式 sideEffect 不自动带 digest）
  digest: step => (step.effect ? `${step.title || t("后台")} → ${step.result || ""}` : ""),
  async run(step, args, { conversation, assistant, signal }) {
    const id = args.id.trim(),
      stop = args.stop === true;
    if (/^t\d+$/.test(id)) return checkTimer(step, id, stop, conversation, signal);
    const started = bgStepOf(conversation, id);
    step.title = `${id}${stop ? t(" · 结束") : ""}`;
    if (!started) throw Error(t`当前对话没有编号为 ${id} 的后台指令`);
    if (!started.bg?.key) throw Error(t`后台指令 ${id} 缺少身份凭据，不能安全操作`);
    // 带上开它时记下的 key：编号在桥接重启后会重数，只凭编号会读到、停掉同号的另一条（见 server/work/shell.js 的 checkBackground）
    const data = await bridge("/api/work/check", { id, stop, wait: Number(args.wait) || 0, key: started.bg.key }, signal);
    // 停止确认了才撤监听：请求失败、桥接没收到的话，后台照旧跑着，撤了就再没人叫醒（abort 之后不会重挂）。
    // 还跑着的（杀了还没落下）也别撤：签要等它真结束才收口，现在就撤的话它永远停在「进行中」，
    // 漏壶一直列着，等着它的帮手也一直睡着（见 watchBackground 的 finally）
    if (stop && started && !data.running) bgWatches.get(started.id)?.abort();
    step.output = commandOutput(data);
    if (!data.running) {
      step.exitCode = data.exitCode;
      if (started) settleBackground(started, stop ? "stopped" : "done", data.exitCode, assistant);
    }
    const state = data.running
      ? stop
        ? t`${data.id} 还在进行`
        : prompt("work.bgStillRunning", { id: data.id })
      : t`${data.id} 已结束，退出码：${data.exitCode}`;
    return {
      ok: true,
      content: t`${state}\n--- 新的 stdout ---\n${data.stdout || t("(空)")}\n--- 新的 stderr ---\n${data.stderr || t("(空)")}`,
      display: data.running ? "进行中" : stop ? "已结束" : `已结束 · 退出码 ${data.exitCode}`
    };
  }
});

// ---------- 前台指令转入后台 ----------
// 正跑着的前台指令：ticket → 哪段对话、谁开的（帮手开的带 scope）。补言、主模型递话给帮手时，那一位手上的都转入后台——
// 工具结果当即交回，话在回合边界随之递上；进程照跑，结束时叫醒。不掐，也不等它跑完才递
const foregroundRuns = new Map();
/** @param {string} conversationId @param {string} [scope] */
function releaseForeground(conversationId, scope) {
  for (const [ticket, run] of foregroundRuns)
    if (run.conversation === conversationId && run.scope === scope) void bridge("/api/work/release", { ticket }).catch(() => {});
}

// ---------- 后台指令结束即叫醒 ----------
// 桥接那头等它结束再回话（/api/work/watch，走总线不占连接），结果照帮手回报的路子寄给这段对话（mailReport）：
// 正作答就在回合边界递上，没在作答就另起一答。模型挂上就能收尾去睡，不必轮询；只等时刻则用 set_timer（见 23-timer.js）。
// 页面刷新后重新等上（rewatchBackground）；桥接那头只报一回，几处页面同等着也不会叫醒两次
/** @param {Conversation} conversation @param {Message} assistant @param {Step} step */
function watchBackground(conversation, assistant, step) {
  if (bgWatches.has(step.id) || !step.bg) return;
  // 叫醒时用这段对话自己的模型（续答与记账都归它），不是页面此刻开着的那段的
  const controller = new AbortController(),
    profile = requestJob(conversation.id)?.profile || activeProfile(conversation);
  bgWatches.set(step.id, controller);
  holdAwake();
  renderClepsydra();
  bridge("/api/work/watch", { id: step.bg.id, key: step.bg.key }, controller.signal)
    .then(
      data => {
        if (data.superseded) return;
        // 等的这阵子别处可能写过这段，store 里已换了对象：签要改在当前那份上，改在旧的上人看不到、也存不下
        const message = store.conversations.find(c => c.id === conversation.id)?.messages.find(m => m.id === assistant.id),
          current = message && allSteps(message).find(s => s.id === step.id);
        if (current?.bg) {
          assistant = message;
          step = current;
        }
        // 随桥接重启而止：只把签改了，不叫醒。重启是人自己动的手，挂着的多是预览、服务，叫醒了模型多半挨个重开；
        // 真等着结果的（训练），模型下一问从行迹摘要里看得到它止了。结束得久、被后起的指令挤出记录的（evicted）另说一句：
        // 不是重启，是结果没留住，同样不叫醒
        if (data.lost) return settleBackground(step, data.evicted ? "evicted" : "lost", undefined, assistant);
        // 模型自己看过它结束了（check_command），只把签改成已结束，不再叫醒
        const fresh = !data.reported;
        if (fresh) step.output = trimOutput([step.output, commandOutput(data)].filter(Boolean).join("\n"));
        // 模型亲手按了结束、三秒里进程还没退出的：它此刻才退出，不必再叫醒一回（不然刚起的服务被自己再报一次）
        if (data.stopped) return settleBackground(step, "stopped", data.exitCode, assistant);
        // 先把回报连同稳定投递号记在这一步上，再改签、再寄：页面若在「桥接回了」与「回报落盘」之间刷掉，
        // 开页时凭这一步把话续递出去；寄到之后凭投递号去重，不会因为刷新寄两回。
        const delivery = `bg:${step.id}`,
          report = fresh
            ? prompt("work.bgDone", {
                id: data.id,
                command: String(data.command || step.title).slice(0, 200),
                exitCode: data.exitCode,
                duration: spanText(data.durationMs),
                stdout: data.stdout || t("(空)"),
                stderr: data.stderr || t("(空)")
              })
            : "",
          relay = {
            step: step.id,
            title: data.id,
            ok: data.exitCode === 0,
            kind: "bg",
            exitCode: data.exitCode,
            delivery,
            ...(step.gist ? { gist: step.gist } : {})
          };
        if (fresh) step.bg.report = { text: report, relay };
        settleBackground(step, "done", data.exitCode, assistant);
        if (!fresh) return;
        // 回报先落盘（签已经在 settleBackground 里改好），再交给收件口；落盘没赶上也还有这一步可凭
        saveStore();
        mailReport(conversation, { report, step, profile, relay });
      },
      error => {
        if (error.name === "AbortError") return;
        // 桥接断了一下（重启、睡眠醒来）：稍候再等；重启过的，那时会回 lost
        setTimeout(() => {
          if (store.conversations.some(c => c.id === conversation.id) && step.bg?.state === "running")
            watchBackground(conversation, assistant, step);
        }, 10000);
      }
    )
    .finally(() => {
      if (bgWatches.get(step.id) === controller) bgWatches.delete(step.id);
      holdAwake();
    });
}
// 签上写它此刻的样子：结束了（退出码）、亲手结束、随桥接重启而没了、结束得久没能留住
/** @param {Step} step @param {"done"|"stopped"|"lost"|"evicted"} state @param {Message} assistant */
function settleBackground(step, state, exitCode, assistant) {
  if (!step.bg || step.bg.state !== "running") return;
  bgWatches.get(step.id)?.abort();
  step.bg.state = state;
  if (exitCode !== undefined) step.exitCode = exitCode;
  step.result =
    state === "lost"
      ? `后台 ${step.bg.id} · 随桥接重启而止`
      : state === "evicted"
        ? `后台 ${step.bg.id} · 结束得久，结果没能留住`
        : `后台 ${step.bg.id} · 已结束${exitCode !== undefined && exitCode !== null ? ` · 退出码 ${exitCode}` : ""}`;
  const conversation = store.conversations.find(c => c.messages.includes(assistant));
  if (conversation) {
    markDirty(conversation.id);
    if (state === "done" || state === "stopped") workQueueRefresh(conversation);
  }
  saveStoreSoon();
  refreshSteps(assistant);
  renderClepsydra();
  // 帮手开的：它若睡着等，叫它看一眼——有信就接着做，等的都了结了就收工（随桥接重启而止的不寄信，见 mailHelper）
  if (step.scope && conversation) (crews.get(conversation.id) || []).find(box => box.sub.id === step.scope)?.wake?.();
}
// 候在页面上叫什么：起它时那句白话（run_command 的 description、set_timer 的 note），bg1、t1 这样的编号只对模型有用；没写的才退回编号
/** @param {Step} step */
function bgName(step) {
  return step.gist || step.bg?.id || step.timer?.id || "";
}
/** 回报细线、行迹里那一小步、导出写的「谁结束了」 @param {Relay} relay */
function bgEndedText(relay) {
  // 随桥接重启而止原先也叫醒、留了细线（已不再叫醒）：旧记录照原样写
  if (relay.lost) return relay.gist ? t`后台「${relay.gist}」随桥接重启而止` : t`后台 ${relay.title} 随桥接重启而止`;
  return relay.gist ? t`后台「${relay.gist}」已结束` : t`后台 ${relay.title} 已结束`;
}
// 这段对话里编号为 id 的那条后台指令（编号在桥接重启后会重数：取最近的一条）
/** @param {Conversation} conversation */
function bgStepOf(conversation, id) {
  return (
    conversation.messages
      .flatMap(message => allSteps(message))
      .filter(step => step.bg?.id === id)
      .at(-1) || null
  );
}
// 开页或接手一段对话时：后台回报已经写在这一步上、却还没送到模型的，续递；已经送到（投递号在对话里）的，
// 把记号清掉。与定时到点同一条路：先有可恢复的回报，再确认送达，按稳定投递号去重。
/** @param {Conversation} conversation */
function settleBackgroundReports(conversation) {
  let changed = false;
  for (const message of conversation.messages || [])
    for (const step of allSteps(message)) {
      const stored = step.bg?.report;
      if (!stored) continue;
      if (timerReportSeen(conversation, stored.relay.delivery, true)) {
        delete step.bg.report;
        changed = true;
      } else {
        mailReport(conversation, { report: stored.text, step, profile: activeProfile(conversation), relay: stored.relay });
      }
    }
  if (changed) {
    markDirty(conversation.id);
    saveStoreSoon();
  }
}
// 开页时：还记着「在等」的后台指令重新等上（桥接没重启过，它们多半还在跑，或已结束等着报）；别处正作答的那几段留给别处。
// 帮手开的也等上：帮手已随刷新收工，信不再送（见 mailHelper），签照样改成已结束
// 跟读每三秒走一趟：只给这一趟真正接过手的几段补（传 ids），别每次把全库的步骤翻一遍；开页、换根不给 ids，照旧全查
function rewatchBackground(ids = null) {
  const wanted = Array.isArray(ids) ? new Set(ids) : null;
  for (const conversation of store.conversations) {
    if (wanted && !wanted.has(conversation.id)) continue;
    if (remoteBusy.has(conversation.id)) continue;
    for (const message of conversation.messages)
      for (const step of allSteps(message)) if (step.bg?.state === "running") watchBackground(conversation, message, step);
    settleBackgroundReports(conversation);
  }
}
// 撤约在途只压住投递，不是已撤的凭据。按步骤认：跟读可以换掉对话对象。
const retiringTimers = new Map();
const timerRetirementKey = (to, step) => JSON.stringify([to, step]);
/** @param {string} to @param {string} [step] */
function timerRetiring(to, step) {
  const retirement = step && retiringTimers.get(timerRetirementKey(to, step));
  return !!retirement && retirement.scope === bootstrap.store;
}
/** @param {Conversation} conversation @param {Message} message @param {Step} step */
async function cancelRetiredTimer(conversation, message, step) {
  const scope = bootstrap.store,
    id = step.timer.id,
    to = conversation.id,
    key = timerRetirementKey(to, step.id);
  if (timerRetiring(to, step.id)) return;
  const retirement = { scope },
    target = timerCancelTarget(to, step.id, step.timer);
  retiringTimers.set(key, retirement);
  try {
    // 同一步的约即使回执丢过，按步骤再撤也安全；短号在同段对话里也可能被重用。
    for (const wait of [0, 350, 1000]) {
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      if (bootstrap.store !== scope) return;
      try {
        const result = await storeBridge("/api/timer/cancel", target, AbortSignal.timeout(5000));
        if (bootstrap.store !== scope) return;
        if (typeof result?.found !== "boolean") continue;
        // found:false 也表示这一步已无活约（例如上一趟写成、回话没到）。
        // 对话可能已删或让别页换了对象，别把旧副本写回去。版本换下后仍保留的，才记回那一答。
        if (store.conversations.includes(conversation) && !remoteBusy.has(to) && everyMessage(conversation).includes(message)) {
          markDirty(to);
          settleTimer(step, "stopped", message);
        }
        return;
      } catch {}
    }
    if (bootstrap.store === scope) toast(t`未能确认旧版定时 ${id} 已撤回，可能仍在排程`, 8000);
  } finally {
    if (retiringTimers.get(key) === retirement) retiringTimers.delete(key);
  }
}
// 候随它所属的那几答收口——重答改问、切版本、删对话都经这里，不各写一份：挂它的那一步没了，到时也无处可报，
// 后台指令连进程收掉（不然成了占着端口的孤儿，新的一版再起同一个服务就撞上），约好的时刻取消。按「止」不经这里（见 haltConversation）
/** @param {Conversation} conversation @param {Message[]} messages */
/** @param {Conversation} conversation @param {Message[]} messages @returns {number} 发起停止的条数（后台与定时合计） */
function releaseBackground(conversation, messages) {
  let released = 0;
  for (const message of messages)
    for (const step of allSteps(message)) {
      if (step.timer?.state === "waiting") {
        void cancelRetiredTimer(conversation, message, step);
        released += 1;
      }
      if (step.bg?.state !== "running") continue;
      const { id, key } = step.bg;
      settleBackground(step, "stopped", undefined, message);
      void bridge("/api/work/check", { id, key, stop: true }).catch(() => {});
      released += 1;
    }
  markDirty(conversation.id);
  return released;
}
function commandOutput(data) {
  return trimOutput([data.stdout, data.stderr].filter(Boolean).join(data.stdout && data.stderr ? "\n--- stderr ---\n" : ""));
}
// 文件与指令工具发给桥接的共同几样：落在哪个目录、能不能出目录、沙箱开没开、这段对话的档位
/** @param {Conversation} conversation */
function workScope(conversation) {
  const workdir = workRoot(conversation);
  if (!workdir) throw Error(t("此对话没有可用的目录（本机桥接不在线）"));
  return { workdir, roam: roamAllowed(), sandbox: sandboxed(), permission: commandPolicyOf(conversation) };
}
// 文件工具能不能出目录：设置里的「可及范围」，默认全盘（系统级配置、别处的资料本就该读得到）
function roamAllowed() {
  return store.settings.toolReach !== "inside";
}

// 「问而后行」里的本机规则：明确只读才免确认。系统检查纳入白名单；只允许一组纯展示管道，脚本块、远程会话与重定向仍去请示
const READ_ONLY_COMMAND =
    /^(?:git\s+(?:status|log|diff|show|rev-parse|ls-files|remote\s+-v)\b|git\s+branch(?:\s+(?:-a|-r|-v|-vv|--list))*\s*$|(?:ls|dir|tree|pwd|cat|type|head|tail|wc|grep|findstr|which|where|whoami|hostname|uname|uptime|free|df|du|ps|lscpu|lsmem|lsblk|lspci|lsusb|id|groups|sw_vers|vm_stat)\b|Get-(?:ChildItem|Content|Location|Command|Item|ItemProperty|Date|ComputerInfo|CimInstance|WmiObject|Process|Service|NetAdapter|NetIPConfiguration|NetIPAddress|NetRoute|NetTCPConnection|NetUDPEndpoint|DnsClientServerAddress|Volume|Disk|Partition|PhysicalDisk|StorageReliabilityCounter|MpComputerStatus|HotFix|WinEvent|EventLog|ScheduledTask|LocalUser|LocalGroup|Acl|Package)\b|Select-String\b|(?:systeminfo|tasklist|driverquery|netstat)\b|mount\s*$|ipconfig(?:\.exe)?(?:\s+\/(?:all|displaydns))?\s*$|sc(?:\.exe)?\s+query\b|wmic(?:\.exe)?\b[^\n]*\bget\b|wsl(?:\.exe)?\s+(?:--status|--version|-l\b|--list\b)|docker\s+(?:version|info|ps|images)\b|(?:node|npm|npx|python|python3|pip|dotnet|java|go|cargo|rustc|ruby|php|git)\s+(?:-v|-V|--version|version)\s*$)/i,
  READ_ONLY_PIPE =
    /^(?:Select-Object|Select-String|Where-Object|Sort-Object|Format-Table|Format-List|Out-String|ConvertTo-Json|Measure-Object|Group-Object|findstr|grep|head|tail|wc)\b/i;
function isReadOnlyCommand(command) {
  const text = String(command || "").trim();
  // 断句的字符都不算只读。回车与换行一样要挡：PowerShell 把单独一个 CR 也当换行
  // （`a\rb` 是两条语句），漏了它，一条删改指令就能藏在「只读」的名头下跑——问而后行里免确认，
  // 旁注里更是只认这个判据（旁注不请示、不转后台）。
  if (/[;&<>`\r\n{}()]|\|\|/.test(text) || /-(?:ComputerName|CimSession|Session|Credential)\b/i.test(text)) return false;
  // git log / diff 带 --output 会写文件，--ext-diff 会跑外部程序：都不算只读
  if (/--output\b|--ext-diff\b|--textconv\b/i.test(text)) return false;
  // 读着不放的（Get-Content -Wait、tail -f）会一直挂到超时：照样请示
  if (/\s-Wait\b|\btail\s+(?:-\w*f|--follow)/i.test(text)) return false;
  const parts = text.split("|").map(part => part.trim());
  // diff/show 与带补丁的 log 可能运行仓库配置的外部程序。只认可明确关闭两者的简单写法。
  const gitPatch =
    /^git\s+(?:diff|show)\b/i.test(parts[0]) ||
    (/^git\s+log\b/i.test(parts[0]) &&
      /(?:\s-[A-Za-z]*[pcu]\b|\s--(?:patch|cc|combined-all-paths|stat|numstat|shortstat|dirstat|raw)\b)/i.test(parts[0]));
  if (gitPatch) {
    const options = parts[0].split(/\s+--(?:\s|$)/, 1)[0];
    if (/["'\\]/.test(options)) return false;
    if (!/(?:^|\s)--no-textconv(?:\s|$)/i.test(options) || !/(?:^|\s)--no-ext-diff(?:\s|$)/i.test(options)) return false;
  }
  return !!parts[0] && READ_ONLY_COMMAND.test(parts[0]) && parts.slice(1).every(part => READ_ONLY_PIPE.test(part));
}
// 沙箱会拦下的指令：请示时写明原因（去掉「沙箱拒绝：」的前缀），批了这一条就出沙箱跑
/** @param {Step} step */
function sandboxWhyHtml(step) {
  return step.sandboxWhy
    ? `<div class="approval-sandbox">${t`沙箱会拦下：${escapeHtml(t(step.sandboxWhy.replace(/^沙箱拒绝：/, "")))}。运行即在沙箱外执行这一条。`}</div>`
    : "";
}
/** @param {Step} step */
function commandApprovalHtml(step) {
  return `<div class="approval-head"><span class="seal approval-seal" aria-hidden="true">${t(`问`)}</span><span class="approval-title">${isWork(currentConversation()) ? t("执事请示") : t("本机请示")} ${t(`· 运行此指令`)}${step.background ? t("（后台）") : ""}</span><span class="approval-hint" title="${t(`输入框留空时，Enter 即运行`)}">${t(`Enter 运行`)}</span></div>${gistHtml(step)}<pre class="approval-cmd">${escapeHtml(step.title)}</pre>${sandboxWhyHtml(step)}<div class="approval-actions"><button type="button" data-approve="run">${t(`运行`)}</button><button type="button" data-approve="skip">${t(`跳过`)}</button><button type="button" data-approve="auto" title="${t(`径行：此对话中后续指令不再询问`)}">${t(`径行`)}</button></div>`;
}
