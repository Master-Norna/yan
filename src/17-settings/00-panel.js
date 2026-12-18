// 言 · 设置 · 外壳：各栏的登记、开合与画法；通用、工具、个性化这几栏
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
// 设置的各栏：画法、接事件、题下一句导语成组登记，左侧栏目钮（index.html 的 .tab-btn）照 data-tab 认。换一栏只画、只接这一栏；
// 各栏自己的面板写在各自领域里（记忆在 11-memory，游目在 26-stage/40-settings），这里只登记。加一栏只需加一行与一枚栏目钮。
// 导语是题记，只管气韵，不讲这一栏怎么用（用法进 设置 → 文档）；这一栏是什么，靠近栏目钮浮出一句白话（data-tip）
/** @type {Record<string, [() => string, (() => void) | null, string]>} */
const SETTINGS_TABS = {
  general: [generalSettingsHtml, bindGeneralSettings, t("凡事豫则立，不豫则废。")],
  appearance: [appearanceSettingsHtml, null, t("文质彬彬，然后君子。")],
  models: [modelsSettingsHtml, bindModelSettings, t("君子生非异也，善假于物也。")],
  presets: [presetsSettingsHtml, bindPresetEvents, t("画竹，必先得成竹于胸中。")],
  tools: [toolsSettingsHtml, bindToolSettings, t("工欲善其事，必先利其器。")],
  duty: [dutySettingsHtml, bindDutySettings, t("尺有所短，寸有所长。")],
  env: [envSettingsHtml, bindEnvEvents, t("万事俱备，只欠东风。")],
  mcp: [mcpSettingsHtml, bindMcpEvents, t("他山之石，可以攻玉。")],
  skills: [skillsSettingsHtml, bindSkillSettings, t("闻道有先后，术业有专攻。")],
  stage: [stageSettingsHtml, bindStageSettings, t("游目骋怀，足以极视听之娱。")],
  memory: [memorySettingsHtml, bindMemoryEvents, t("温故而知新。")],
  guide: [guideSettingsHtml, bindGuideEvents, t("清简为骨，纸墨为意。")]
};
let settingsTab = "general";
let settingsReturnFocus = null;
function openSettings(tab = settingsTab) {
  if ($("#settingsModal").classList.contains("hidden")) settingsReturnFocus = document.activeElement;
  persistDraft();
  rememberScrollPosition();
  settingsTab = tab;
  showNow($("#settingsModal"));
  renderSettings();
  $("#closeSettings").focus();
}
function closeSettings() {
  hideWithFade($("#settingsModal"));
  if (settingsReturnFocus?.isConnected) settingsReturnFocus.focus();
  settingsReturnFocus = null;
  // 「另起一类」后没写正文就关了窗：那一空类不留（文本框随窗撤掉时未必触发 blur）
  const kept = store.memory.items.filter(item => String(item.text || "").trim());
  if (kept.length !== store.memory.items.length) {
    store.memory.items = kept;
    saveStore();
  }
  render();
}
// 更新那一块的操作：回执回来时先看这一趟还算不算数——后发的操作压在先发的上面（同一块面板一个闭包），
// 换过存储根更是整块都不作数。算清楚了再改状态，别反过来
let releaseOpSeq = 0;
function beginReleaseOp() {
  return { scope: bootstrap.store, seq: ++releaseOpSeq };
}
// 这一趟还算不算数：存储根没换过、也没有更新的操作压在它上面
function releaseOpCurrent(op, now = { store: bootstrap.store, seq: releaseOpSeq }) {
  return op.scope === now.store && op.seq === now.seq;
}
// 版本与更新：检查只问正式发布；下载与安装都经桥接（见 server/update.js 与 server/update-runner.js）
function renderReleaseFooter() {
  const nav = $(".settings-nav");
  let host = $("#releaseFooter");
  if (!host) {
    host = document.createElement("div");
    host.id = "releaseFooter";
    host.className = "settings-release";
    host.innerHTML = `<div class="settings-release-row"><span id="releaseVersion"></span><button type="button" id="releaseCheck">${brushIcon("reload")}<span>${t("检查更新")}</span></button></div><div id="releaseStatus" role="status" aria-live="polite"></div>`;
    nav.append(host);
    const button = $("#releaseCheck"),
      label = button.querySelector("span"),
      status = $("#releaseStatus");
    // waiting：查到的正式版；downloaded：已经收进存储根的包；phase 防连点
    let waiting = null,
      downloaded = null,
      phase = "idle";
    // 图标说这一步做什么：查是一笔回转的圆相，下与装都落在那一笔下载上（字已说明是下载还是安装）
    const setIcon = name => {
      const icon = button.querySelector("svg.brush");
      if (icon) icon.outerHTML = brushIcon(name);
    };
    const show = (text, fresh = false) => {
      status.textContent = text;
      status.title = text; // 一行放不下时省略，悬停看全文
      status.classList.toggle("has-update", fresh);
    };
    const settle = () => {
      button.disabled = false;
      button.classList.remove("checking");
      label.textContent = downloaded ? t("安装并重启") : waiting ? t("下载更新") : t("检查更新");
      setIcon(waiting || downloaded ? "download" : "reload");
    };
    // 换过存储根：旧根里下的包与新位置不相干，回执与状态一并作废，别让按钮还写着「安装并重启」。
    // 序号一并推进：还在路上的那一趟回来时不许再改这一块
    host._releaseReset = () => {
      releaseOpSeq += 1;
      waiting = null;
      downloaded = null;
      phase = "idle";
      show("");
      settle();
    };
    const check = async () => {
      phase = "checking";
      button.disabled = true;
      button.classList.add("checking");
      label.textContent = t("检查中");
      show("");
      try {
        const result = await bridge("/api/update/check", {}, AbortSignal.timeout(35000));
        if (result.status === "available") {
          waiting = result;
          show(t`发现新版本 v${result.version}`, true);
        } else if (result.status === "current") show(t("已是最新版本"));
        else show(t("当前平台暂无发布包"));
      } catch {
        show(t("检查更新失败"));
      }
      phase = "idle";
      settle();
    };
    const download = async () => {
      const op = beginReleaseOp();
      phase = "downloading";
      button.disabled = true;
      button.classList.add("checking");
      label.textContent = t("下载中");
      show(t`正在下载 v${waiting.version}`);
      try {
        // 回执先拿在手里，确认这一趟还算数才写进状态：先写共享的 downloaded、再发现根变了，
        // 会把中途在新根里下好的那一份一并抹掉
        const receipt = await bridge(
          "/api/update/download",
          { version: waiting.version, url: waiting.url },
          AbortSignal.timeout(15 * 60 * 1000)
        );
        if (!releaseOpCurrent(op)) {
          // 换过存储根、且没有更新的操作压在它上面：这一块的回执照旧作废
          if (op.scope !== bootstrap.store && op.seq === releaseOpSeq) {
            waiting = null;
            downloaded = null;
            show(t("存储位置已变化，请重新检查更新"));
          }
          return;
        }
        downloaded = receipt;
        show(t`已下载 v${downloaded.version}，可安装`, true);
      } catch (error) {
        if (releaseOpCurrent(op)) show(error.message ? friendlyError(error.message) : t("下载更新失败"));
      } finally {
        // 这一块的状态只在还没有更新的操作时归位；被后一趟压着时，交给那一趟收尾
        if (op.seq === releaseOpSeq) {
          phase = "idle";
          settle();
        }
      }
    };
    const install = async () => {
      const op = beginReleaseOp();
      phase = "installing";
      button.disabled = true;
      button.classList.add("checking");
      label.textContent = t("安装中");
      try {
        await bridge("/api/update/install", { version: downloaded.version }, AbortSignal.timeout(30000));
        // 安装途中换过存储根、或又发了别的操作：这一趟的回执不再作数，别提示「正在退出」
        if (!releaseOpCurrent(op)) return;
        show(t("正在退出并安装，稍后重新打开"));
        return; // 桥接要退出了，按钮不再恢复
      } catch (error) {
        if (!releaseOpCurrent(op)) return;
        show(error.message ? friendlyError(error.message) : t("安装失败"));
      }
      phase = "idle";
      settle();
    };
    button.addEventListener("click", () => {
      if (phase !== "idle") return;
      if (downloaded) void install();
      else if (waiting) void download();
      else void check();
    });
  }
  // 换过存储根：旧根里下的包与新位置不相干，回执与状态一并作废
  if (host._releaseScope !== bootstrap.store) {
    host._releaseScope = bootstrap.store;
    host._releaseReset?.();
  }
  $("#releaseVersion").textContent = `v${bootstrap.version || APP_VERSION}`;
}
function renderSettings() {
  renderReleaseFooter();
  if (!SETTINGS_TABS[settingsTab]) settingsTab = "general";
  const [html, bind, lead] = SETTINGS_TABS[settingsTab];
  document.querySelectorAll(".tab-btn").forEach(b => b.classList.toggle("active", b.dataset.tab === settingsTab));
  const host = $("#settingsContent");
  const tabChanged = host.dataset.tab !== settingsTab;
  host.dataset.tab = settingsTab;
  host.innerHTML = html();
  // 每栏题头：这一栏的笔意图标、标题，题下导语，压一道墨线。记忆、文档目录题后另有一行事实，自己画好题头；
  // 文档里翻开的一篇有自己的书口，不加
  const title = host.querySelector("h2");
  let head = host.querySelector(".settings-head");
  if (!head && title && !title.previousElementSibling) {
    head = document.createElement("div");
    head.className = "settings-head";
    head.innerHTML = brushIcon(settingsTab, "settings-mark");
    title.before(head);
    head.append(title);
  }
  if (head) head.insertAdjacentHTML("beforeend", `<p class="settings-lead">${lead}</p>`);
  // 栏里的内容整片换过，挂在里头的事件随旧节点撤了；只有挂在容器本身上的要撤（游目那栏用它接点按）
  host.onclick = null;
  bindSettingRows();
  bind?.();
  if (tabChanged) {
    host.classList.remove("tab-fade");
    void host.offsetWidth;
    host.classList.add("tab-fade");
  }
}
// 设置窗本身：开合、栏目钮、点窗外即收、Tab 不跑出窗外（boot 时接一次）
function bindSettingsShell() {
  $("#openSettings").onclick = () => openSettings("general");
  $("#closeSettings").onclick = closeSettings;
  $("#settingsModal").addEventListener("click", e => {
    if (e.target === $("#settingsModal")) closeSettings();
  });
  $("#settingsModal").addEventListener("keydown", e => {
    if (e.key === "Tab" && !confirmResolve) trapModalFocus(e, $("#settingsModal"));
  });
  document.querySelectorAll(".tab-btn").forEach(
    button =>
      (button.onclick = () => {
        settingsTab = button.dataset.tab;
        renderSettings();
      })
  );
  $("#importInput").onchange = async e => {
    const [file] = e.target.files;
    e.target.value = "";
    if (file) await importData(file);
  };
}
// 存储位置：对话、卷宗、配置（含模型配置）都在这一个 .yan 目录里，几个浏览器共用；换位置时整份拷过去，旧处留着
function storageSettingsHtml() {
  const info = bootstrap.store || {},
    parent = info.parent || "";
  return `<div class="setting-row"><div class="setting-copy"><strong>${t(`存储位置`)}</strong><small><code title="${escapeHtml(info.root || "")}">${escapeHtml(info.root || "")}</code></small></div><div class="setting-actions setting-directory"><input id="settingStore" class="field" spellcheck="false" autocomplete="off" placeholder="${escapeHtml(parent)}" value="${escapeHtml(parent)}"><button id="settingStorePick" class="outline-btn" type="button">${t(`选择…`)}</button></div></div>`;
}
function generalSettingsHtml() {
  return `<h2>${t(`通用`)}</h2><div class="setting-row"><div class="setting-copy"><strong>${t(`显示名称`)}</strong><small>${t(`侧栏中显示的称呼`)}</small></div><input id="settingName" class="field" value="${escapeHtml(store.settings.name)}"></div>${segmentRow(
    t("语言"),
    t("界面所用的语言；切换后页面重新载入"),
    "language",
    [
      ["zh", "中文"],
      ["en", "English"]
    ],
    LANG
  )}${segmentRow(
    t("桌面通知"),
    notifyHint(),
    "notify",
    [
      ["true", t("开")],
      ["false", t("关")]
    ],
    store.settings.notify === true
  )}${storageSettingsHtml()}<div class="setting-row"><div class="setting-copy"><strong>${t(`本机数据`)}</strong><small>${t`${store.conversations.length} 段对话 · ${libraryTotal()} 件卷宗 · 配置 ${storageSize()} · 附件原件 ${formatFileSize(usedAttachmentBytes())}`}</small></div><div class="setting-actions"><label class="check"><input id="exportFiles" type="checkbox">${t(`含附件原件`)}</label><button id="exportData" class="outline-btn">${t(`导出备份`)}</button><button id="importData" class="outline-btn">${t(`导入备份`)}</button></div></div><div class="setting-row"><div class="setting-copy"><strong>${t(`清空所有对话`)}</strong><small>${t(`模型配置、个性化与卷宗将保留`)}</small></div><button id="clearAll" class="danger-btn">${t(`清空对话`)}</button></div>`;
}
// 工具：沙箱、三档指令权限、可及范围——模型能动手的边界都在这一栏
function toolsSettingsHtml() {
  const policy = normalizeCommandPolicy(store.settings.commandPolicyDefault);
  return `<h2>${t(`工具`)}</h2>${segmentRow(
    t("沙箱"),
    sandboxed() ? t("按对话档位筛查指令，过滤机密环境变量") : t("指令权限仍生效"),
    "sandbox",
    [
      [true, t("开")],
      [false, t("关")]
    ],
    sandboxed()
  )}${segmentRow(
    t("指令权限"),
    t("新对话的默认档位"),
    "commandPolicyDefault",
    Object.entries(COMMAND_POLICY_META).map(([value, [label]]) => [value, label]),
    policy
  )}${segmentRow(
    t("文件工具可及范围"),
    strictSandbox(policy) ? t("默认档位仅及目录内；审而后行与径行按此项") : t("仅限文件工具，不影响指令"),
    "toolReach",
    [
      ["anywhere", t("全盘")],
      ["inside", t("目录内")]
    ],
    roamAllowed() ? "anywhere" : "inside"
  )}<div class="setting-row"><div class="setting-copy"><strong>${t(`联网检索`)}</strong><small id="searchStatus">${t(`经本机桥接`)}</small></div><button id="testSearch" class="outline-btn" type="button">${t(`测试联网`)}</button></div>`;
}
function appearanceSettingsHtml() {
  const s = store.settings;
  return `<h2>${t(`个性化`)}</h2>${segmentRow(
    t("主题"),
    t("随系统或固定明暗"),
    "theme",
    [
      ["light", t("亮")],
      ["dark", t("暗")],
      ["system", t("系统")]
    ],
    s.theme
  )}${segmentRow(
    t("界面动效"),
    t("落墨与天光、印章呼吸与开合过渡"),
    "inkMotion",
    [
      ["on", t("开")],
      ["system", t("随系统")],
      ["off", t("关")]
    ],
    s.inkMotion || "on"
  )}${segmentRow(
    t("简约模式"),
    t("默认收起思绪与各步骤的详情"),
    "compactTrail",
    [
      [true, t("开")],
      [false, t("关")]
    ],
    s.compactTrail === true
  )}${fontRow(s.font)}<div class="setting-row"><div class="setting-copy"><strong>${t(`印色`)}</strong><small>${t(`界面中的点睛之色`)}</small></div><div class="segmented accent-segmented">${["#9b5540", "#536d62", "#5c6386", "#75644f"].map(v => `<button data-setting="accent" data-value="${v}" class="${s.accent === v ? "active" : ""}" style="color:${v}">●</button>`).join("")}</div></div>`;
}
// 字体一行：每个钮用自己那种字写自己的名字，一眼看出气质
function fontRow(active = "mixed") {
  const items = [
    ["mixed", t("混排")],
    ["latin", t("罗马")],
    ["sans", t("黑体")],
    ["serif", t("宋体")],
    ["kai", t("楷体")],
    ["fangsong", t("仿宋")]
  ];
  return `<div class="setting-row"><div class="setting-copy"><strong>${t(`字体`)}</strong><small>${t(`答复与标题用的字`)}</small></div><div class="segmented font-segmented">${items.map(([v, label]) => `<button data-setting="font" data-value="${v}" class="${(active || "mixed") === v ? "active" : ""}" style="font-family:${escapeHtml(FONT_STACKS[v].title)}">${label}</button>`).join("")}</div></div>`;
}
function segmentRow(title, desc, key, items, active) {
  return `<div class="setting-row"><div class="setting-copy"><strong>${title}</strong><small>${desc}</small></div><div class="segmented">${items.map(([v, label]) => `<button data-setting="${key}" data-value="${v}" class="${String(active) === String(v) ? "active" : ""}">${label}</button>`).join("")}</div></div>`;
}

function storageSize() {
  // 只算「配置」那一份（设置、模型、记忆、草稿……，即 配置.json 的内容）；
  // 整份 store 还带着所有对话，长对话能把这一格算成几十 MB，数字误导人也拖慢这一页
  const bytes = new Blob([JSON.stringify(metaOf())]).size;
  return bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
}
// 存储位置的更换排着队来（见 bindGeneralSettings 里的 commitStore）
let storeMoves = Promise.resolve();
// 通用：显示名称、存储位置、备份、清空对话
function bindGeneralSettings() {
  $("#settingName")?.addEventListener("input", e => {
    store.settings.name = e.target.value || t("访客");
    saveStoreSoon();
  });
  // 换位置由桥接裁定：有作答、后台指令或环境作业未结束时不搬；旧处不删，环境不随拷贝。
  // 成功后换用新处的路径，重新对齐对话与配置、查询环境、翻卷宗。
  const storeInput = $("#settingStore");
  let storeTimer = null;
  const commitStore = value => {
    clearTimeout(storeTimer);
    // 一次换完（对话对齐、卷宗重翻、设置页重画）再换下一次：连着换两回时，前一回迟到的收尾不能把页面又画回它那个位置
    storeTimer = setTimeout(() => (storeMoves = storeMoves.then(moveStore, moveStore)), 600);
    const moveStore = async () => {
      const next = String(value || "").trim();
      if (!next || next === (bootstrap.store?.parent || "")) return;
      let data;
      try {
        await settleConfig();
        await flushUsage();
        if (usageUnsent()) throw Error(t("用量尚未记下，请稍后再换存储位置"));
        // 还没拿到磁盘回执的旧根对话先保全；接用已有根后活对象就不再属于本页。
        await keepChatSpills(collectChatSpills()).catch(() => {
          throw Error(t("本机对话存储失败，请先导出备份"));
        });
        data = await storeBridge("/api/store/move", { parent: next }, AbortSignal.timeout(600000));
      } catch (error) {
        return toast(String(error.message || error).slice(0, 80));
      }
      if (!data.moved) return;
      await switchStoreRoot(data);
      void refreshEnv();
      await refreshArchive();
      renderSettings();
      toast(
        t`存储已迁至 ${pathTail(data.root)}；${data.adopted ? t("沿用该处原有数据") : t("旧处原样保留")}${data.busyCount ? t`；${data.busyCount} 个文件正被占用未拷（如 ${data.busy[0]}），可从旧处补拷` : ""}${data.linkCount ? t`；${data.linkCount} 个链接未随迁（如 ${data.links[0]}）：它们仍留在旧处，需要时请在新位置按原样重建` : ""}`,
        // 迁移不完整这件事要看得见：一句比寻常提示多留一会儿，别让它一闪而过
        data.linkCount || data.busyCount ? 9000 : 2200
      );
    };
  };
  storeInput?.addEventListener("change", e => commitStore(e.target.value));
  $("#settingStorePick")?.addEventListener("click", async () => {
    const button = $("#settingStorePick");
    button.disabled = true;
    try {
      const data = await bridge("/api/work/pick", { current: storeInput.value.trim() || bootstrap.store?.parent || "" });
      if (data.paths[0]) {
        storeInput.value = data.paths[0];
        commitStore(data.paths[0]);
      }
    } catch (error) {
      toast(String(error.message || error).slice(0, 80));
    } finally {
      button.disabled = false;
    }
  });
  $("#exportData")?.addEventListener("click", () => exportData($("#exportFiles")?.checked));
  $("#importData")?.addEventListener("click", () => $("#importInput").click());
  $("#clearAll")?.addEventListener("click", async () => {
    if (
      !(await askConfirm({
        title: t("清空全部对话？"),
        body: t`${store.conversations.length} 段对话将被移除，无法撤销；模型配置、个性化与卷宗将保留。`,
        ok: t("清空")
      }))
    )
      return;
    stopAllGenerations();
    void deleteStoredConversations(
      store.conversations.map(c => [
        c.id,
        [
          ...attachmentIds(everyMessage(c)),
          ...draftRecord(c.id).attachments.map(file => file.id),
          ...tailDrafts(c.id)
            .flatMap(draft => draft.attachments)
            .map(file => file.id),
          ...(c.id === currentId ? pendingAttachments.map(file => file.id) : [])
        ]
      ])
    );
    for (const c of store.conversations) dropTailDrafts(c.id);
    store.conversations = [];
    const kept = store.drafts || {};
    store.drafts = {};
    if (kept[NEW_DRAFT_ID]) store.drafts[NEW_DRAFT_ID] = kept[NEW_DRAFT_ID];
    for (const [at, draft] of Object.entries(kept)) if (tailKeyOf(at) === NEW_DRAFT_ID) store.drafts[at] = draft;
    scrollPositions.clear();
    currentId = null;
    pendingAttachments = [];
    saveStore();
    render();
    renderSettings();
    toast(t("所有对话已清空"));
  });
}
// 工具：测试联网
function bindToolSettings() {
  // 测试联网：检索走的是桥接，与哪个模型无关，放在工具一栏
  $("#testSearch")?.addEventListener("click", async () => {
    const status = $("#searchStatus");
    status.textContent = t("检索中…");
    try {
      // 多几个词：被拦时搜索引擎只认第一个词，单个词测不出来
      const data = await bridge("/api/search", { query: t("苏轼 定风波 原文"), count: 3 }, AbortSignal.timeout(30000));
      status.textContent = !data.results?.length
        ? t("已接通，未得结果")
        : data.offTopic
          ? t("已接通，但结果对不上关键词（多半被拦了）")
          : t`可用 · ${data.source} · ${data.results.length} 条结果`;
    } catch (error) {
      status.textContent = friendlyError(error.message).slice(0, 60);
    }
  });
}
// 各栏共用的分段钮：data-setting 是设置里的键、data-value 是值（主题与记忆总开关另有讲究）
function bindSettingRows() {
  document.querySelectorAll("[data-setting]").forEach(
    button =>
      (button.onclick = () => {
        const key = button.dataset.setting,
          value = button.dataset.value;
        // 主题要等动效盖满才写进设置，这时重画会照旧值点亮；选中态就地先挪过来
        if (key === "theme") {
          button.parentElement.querySelectorAll("button").forEach(b => b.classList.toggle("active", b === button));
          switchTheme(value, button);
          return;
        }
        // 换语言：译文表在开页时载入（见 theme-boot.js），存下即重新载入
        // 点的正是眼前的语言（多半是随浏览器来的）：不必重载，但记下这是选定的，往后换了浏览器也照它
        if (key === "language") {
          const was = store.settings.language;
          store.settings.language = value === "en" ? "en" : "zh";
          if (store.settings.language === was) return;
          saveStore();
          if (value !== LANG) location.reload();
          return;
        }
        if (key === "notify") return void setNotify(value === "true");
        store.settings[key] = ["autoTitle", "sandbox", "stageFit", "compactTrail"].includes(key) ? value === "true" : value;
        saveStore();
        applyAppearance();
        if (key === "compactTrail") refreshTrailAppearance();
        renderSettings();
      })
  );
}
defineLayer({ name: "settings", rank: 60, open: () => isShown("#settingsModal"), close: closeSettings });
