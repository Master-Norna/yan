// 言 · 启动、全局事件绑定、侧栏
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
// 停在「生成中」却没人在写的消息（页面刷新了、写的那一处关了）：按中断收束，已写的留着。改了返回 true
// 刷新前还挂在「待寄」的补言：它只在这一页的收件口里，刷新即丢。先把话放回案上（与后来写下的草稿、
// 引文、附件合并），再从行迹里撤下——没递到模型的话不能当作已经结束。
/** @param {Conversation} conversation @param {Message} message */
function restorePendingSupplements(conversation, message) {
  const pending = (message.steps || []).filter(
    step => step.name === "user_note" && step.status === "running" && (step.note || step.quote?.text || step.attachments?.length)
  );
  if (!pending.length) return false;
  const ids = new Set(pending.map(step => step.id));
  message.steps = message.steps.filter(step => !ids.has(step.id));
  if (!message.steps.length) delete message.steps;
  putSupplementsBack(
    conversation,
    pending.map(step => ({ content: step.note || "", quote: step.quote, attachments: step.attachments || [] })),
    { quiet: true }
  );
  return true;
}
/** @param {Conversation} conversation */
function recoverConversation(conversation) {
  let changed = false;
  for (const message of conversation.messages || []) {
    if (restorePendingSupplements(conversation, message)) changed = true;
    if (message.status === "streaming") {
      message.status = "interrupted";
      message.error = "页面刷新或连接中断，已写的部分都在";
      message.interruptedAt = now();
      // 用时停在最后一次存盘时（作答时每秒记一回），起始时刻不再有用
      delete message.startedAt;
      settleSteps(message, "连接中断");
      changed = true;
    } else if ((message.steps || []).some(step => step.sub && step.status === "running") && !crewRunning(conversation.id)) {
      // 这一答早写完了，后台的帮手却还记着「在做」：做它的那一处已经不在了
      settleSteps(message, "页面刷新");
      changed = true;
    }
  }
  for (const thread of conversation.threads || [])
    for (const message of thread.messages || [])
      if (message.status === "streaming") {
        message.status = message.content ? "stopped" : "error";
        message.error = "页面刷新或连接中断";
        // 旁注也照主消息收束：只改消息状态的话，那时还没跑完的步骤会一直转圈
        settleSteps(message, "页面刷新");
        changed = true;
      }
  return changed;
}
// 开页时收束一遍；别处正持有或仍等终稿的不算（见 syncLeases）。后台指令由随后调用的 rewatchBackground 重新监听。
function recoverInterruptedMessages() {
  let changed = false;
  for (const conversation of store.conversations) {
    if (remoteBusy.has(conversation.id) || busyHere(conversation.id) || rewinding.has(conversation.id)) continue;
    if (recoverConversation(conversation)) {
      markDirty(conversation.id);
      changed = true;
    }
  }
  if (changed) saveStore();
}
// 未收到真实租约回话，不把磁盘里的「生成中」当成孤儿；初次失败留给下一次报到重试。
let bootRecoveryPending = true;
async function syncBootLeases() {
  if (!(await syncLeases()) || !bootRecoveryPending) return;
  bootRecoveryPending = false;
  recoverInterruptedMessages();
  rewatchBackground();
  void reconcileTimers();
  void listenTimers();
  renderHistory();
  if (currentId && view === "chat") renderConversation(false);
}
async function boot() {
  // 先定下页签名号（续稿的格子按它认主）：sessionStorage 里的号若被另一活页攥着锁，这里就换号
  await claimTabId();
  // 时令那一件只看日子：先画上，等桥接那一阵角上就是它，不先露出底下那两道圈
  paintSeason();
  await awaitBridge();
  // 浏览器里暂存的（桥接中途断过时没落成盘的对话、上次离页兜住的最新状态）先读回，再与存储根（默认 ~/.yan）里的正本合一次
  await hydrateStore();
  setupMarkdown();
  await syncConfigWithDisk();
  // 关掉的页签留下的续稿（锁已放开、页签号已死去）收成旧续稿，给「取回旧续稿」入口
  await adoptOrphanTails();
  await syncChatsWithDisk();
  // MCP 服务起得慢（起进程、握手）：先起着，头一问发出前会等它；环境备没备好也问一声，系统提示里要说
  void mcpReady();
  void refreshEnv();
  void refreshSkills();
  if (!profiles().some(p => p.id === store.settings.activeProfileId)) store.settings.activeProfileId = profiles()[0]?.id || "";
  // 先问一声别处在作答什么，那几段不当成中断
  await syncBootLeases();
  applyAppearance();
  bindEvents();
  // 模型所用的浏览器若已开着（页面刷新过、桥接重启过），看台直接接上
  void stageLocate();
  (window.requestIdleCallback || (fn => setTimeout(fn, 800)))(() => void themeSheets());
  void refreshArchive();
  // 侧栏的开合记在本机（不随备份走）：宽屏按上次的来，窄屏一律收起；theme-boot 已按同一记录先把宽度放好，这里接过来
  toggleSidebar(isMobile() || localStorage.getItem("yan-sidebar") === "collapsed");
  delete document.documentElement.dataset.sidebar;
  restorePlace();
  render();
  // 低频巡检：哪段改了没标到也兜得住——前台轮着巡，页面藏起来时整份巡一趟（手机切走常常就不回来了）
  setInterval(() => {
    sweepSomeConversations();
    // 目录读取或补删还没收定：巡检时重试，不必等下一次桥接闪断。
    if (chatsBroken) resyncWithDisk();
    else if (hasPendingChatDeletes() || hasDiscardedChatSpills()) void syncChatsWithDisk();
  }, 45000);
  // 每三秒报到：这边持有哪些对话、别处持有哪些。跟读另行等磁盘，不拖住下一次报到。
  setInterval(() => void syncBootLeases(), 3000);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) sweepConversations();
    else {
      void refreshConfigFromDisk();
      // 藏着时报到被浏览器节流，别处在这段里答完了也未必察觉：回到前台先跟上看着的这段，再往里说话
      if (currentId) void catchUpFromDisk([currentId]);
      // 后台里这一答照旧在长（落墨、步骤、帮手回报），页面却排不上版：回来先贴一次底，别停在离开时的高度上；
      // 图片、内联作品等随后才落定，再补一次
      if (view === "chat" && currentId && followBottom) {
        requestAnimationFrame(scrollBottom);
        setTimeout(() => view === "chat" && currentId && followBottom && scrollBottom(), 200);
      }
    }
  });
}

function bindEvents() {
  $("#collapseSidebar").onclick = () => toggleSidebar();
  $("#mobileMenu").onclick = () => toggleSidebar(false);
  // 侧栏的翻页是散列的一段、不绑目录；要归进某组、某目录，从组首「＋」起（原先目录的「＋」点过一回，此后翻页都粘着那个目录）
  $("#newChat").onclick = () => {
    delete store.settings.pendingGroupId;
    delete store.settings.pendingWorkdir;
    saveStoreSoon();
    newChat();
  };
  $("#openLibrary").onclick = () => (view === "library" ? closeLibrary() : openLibrary());
  $("#openGroups").onclick = () => (view === "groups" ? closeGroupsPage() : openGroupsPage());
  bindSettingsShell();
  bindModelMenuEvents();
  $("#themeToggle").onclick = e => switchTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark", e.currentTarget);
  $("#quotaStatus").onclick = () => openSettings("models");
  document.querySelectorAll(".send-trigger").forEach(button => (button.onclick = sendOrStop));
  document.querySelectorAll(".attach-trigger").forEach(
    button =>
      (button.onclick = event => {
        event.stopPropagation();
        openAttachMenu(button);
      })
  );
  $("#confirmOk").onclick = () => settleConfirm(true);
  $("#confirmCancel").onclick = () => settleConfirm(confirmCancelValue);
  $("#confirmModal").addEventListener("click", e => {
    if (e.target === $("#confirmModal")) settleConfirm(false);
  });
  $("#confirmModal").addEventListener("keydown", e => {
    if (e.key === "Tab") trapModalFocus(e, $("#confirmModal"));
  });
  bindViewerEvents();
  bindComposerEvents();
  bindLibraryEvents();
  bindHistoryEvents();
  bindMessageActionEvents();
  bindTrailEvents();
  bindIntentEvents();
  bindApprovalEvents();
  bindHelperEvents();
  bindBubbleEvents();
  bindClepsydraEvents();
  setupChips();
  setupQuoteTip();
  setupSidePanel();
  bindContentEvents();
  bindAttachmentEvents();
  bindStage();
  bindStageInk();
  // 输入法组字中的按键（选词的 Enter、取消组字的 Esc）归输入法：在最外层先拦下，各处的快捷键都不必各自判一回
  window.addEventListener(
    "keydown",
    e => {
      if (e.isComposing || e.keyCode === 229) e.stopImmediatePropagation();
    },
    true
  );
  // Esc 收最上面开着的那一层浮层（各层在自己那一段登记，见 03-ui-utils.js 的 LAYERS）
  window.addEventListener("keydown", e => {
    if (e.key === "Escape") closeTopLayer();
  });
  bindScrollEvents();
  bindOutlineEvents();
  const flushPageState = () => {
    persistDraft();
    flushOnUnload();
    void flushUsage(true);
    releaseLeases();
  };
  // beforeunload 比 pagehide 早，给 IndexedDB 事务多一点提交时间；pagehide 仍兜住不派 beforeunload 的移动端 / 缓存路径。
  // flushOnUnload 自身幂等，不会因为两者都到而重复写。
  window.addEventListener("beforeunload", flushPageState);
  window.addEventListener("pagehide", event => {
    // beforeunload 可能被取消；进往返缓存也要保留当前预览。页面真要卸载时才撤销。
    if (!event.persisted) {
      viewerRevision++; // 已发出的预览若随后才回包，沿换件时的旧回包路径撤销
      revokeViewerUrls();
    }
    flushPageState();
  });
  // 从前进 / 后退缓存回来仍是同一份 JS 状态：允许它在下一次离页时再次落盘。
  window.addEventListener("pageshow", event => {
    if (event.persisted) {
      unloading = false;
      void refreshConfigFromDisk();
      if (currentId) void catchUpFromDisk([currentId]);
      void refreshEnv();
    }
  });
  let wasMobile = isMobile();
  window.addEventListener("resize", () => {
    const mobile = isMobile();
    if (mobile && !wasMobile) toggleSidebar(true);
    wasMobile = mobile;
    syncScrim();
    syncChatScrollGrabber();
  });
  $("#sidebarScrim").onclick = () => toggleSidebar(true);
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
    if (store.settings.theme === "system") {
      applyAppearance();
      if (view === "chat") renderConversation(false);
    }
  });
  reducedMotion.addEventListener?.("change", () => {
    if (store.settings.inkMotion === "system") applyAppearance();
  });
}

function syncScrim() {
  const scrim = $("#sidebarScrim");
  if (isMobile() && !$("#sidebar").classList.contains("collapsed")) showNow(scrim);
  else if (!scrim.classList.contains("leaving")) hideWithFade(scrim);
}
function toggleSidebar(force) {
  const sidebar = $("#sidebar"),
    collapsed = force ?? !sidebar.classList.contains("collapsed");
  sidebar.classList.toggle("collapsed", collapsed);
  if (!isMobile())
    try {
      localStorage.setItem("yan-sidebar", collapsed ? "collapsed" : "open");
    } catch {}
  syncScrim();
  const button = $("#collapseSidebar");
  button.textContent = collapsed ? "›" : "‹";
  button.title = collapsed ? t("展开侧栏") : t("收起侧栏");
}
function toggleHistorySearch(force) {
  const wrap = $("#historySearchWrap"),
    show = force ?? wrap.classList.contains("hidden");
  wrap.classList.toggle("hidden", !show);
  wrap.inert = !show;
  $("#historySearchToggle").classList.toggle("active", show);
  if (show) setTimeout(() => $("#historySearch").focus(), 0);
  else {
    clearTimeout(historySearchTimer);
    if (historyQuery) {
      historyQuery = "";
      $("#historySearch").value = "";
      renderHistory();
    }
  }
}
// 执事 / 对谈：模式跟着正在看的对话走；「翻页」按当前模式新起一段
