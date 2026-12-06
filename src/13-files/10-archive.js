// 言 · 文件 · 卷宗：跨对话保存的文件库——列表、件图、夹，收入、置入、改名与移动
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
let libraryQuery = "";
// ---------- 卷宗：跨对话保存的文件库 ----------
// 卷宗是存储根里的一个目录（bootstrap.work.archive）：拖进来的文件落盘，没绑目录的对话里模型写出的文件也在这里，页面即目录的视图。
let archiveEntries = null,
  archiveDirs = [],
  archiveScratch = null,
  archiveLoading = null,
  /** @type {Promise<void> | null} 排在正取着的那一趟后面的下一趟 */
  archiveQueued = null,
  // 卷宗页此刻站在哪一层（相对卷宗根，"" 即根）：只列这一层的夹与件，拖进来的文件也落在这一层
  libraryDir = "",
  // 正在就地改名的那一项（文件或夹的路径）；空即没有
  libraryRenaming = "";
const ARCHIVE_DRAG = "application/x-yan-archive",
  ATTACHMENT_DRAG = "application/x-yan-attachment",
  LOCAL_FILE_DRAG = "application/x-yan-local-file",
  QUOTE_DRAG = "application/x-yan-quote";
function parentDir(path) {
  const at = String(path).lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}
function resetArchiveState() {
  archiveEntries = archiveScratch = archiveLoading = archiveQueued = null;
  archiveDirs = [];
  libraryDir = libraryRenaming = "";
}
async function refreshArchive() {
  const scope = bootstrap.store,
    root = archiveDir(),
    sameRoot = () => scope === bootstrap.store && root === archiveDir();
  // 正取着的那一趟可能早于刚才的改动（新建夹、改名、收入）：复用它就拿回改动前的列表，重画时冲掉新夹与改名框。
  // 排一趟在它后面再取，几处同时要的并成这一趟；换根后旧请求不再接手新请求的状态。
  if (archiveLoading) {
    if (!archiveQueued) {
      const queued = archiveLoading.then(() => {
        if (archiveQueued !== queued || !sameRoot()) return;
        archiveQueued = null;
        return refreshArchive();
      });
      archiveQueued = queued;
    }
    return archiveQueued;
  }
  const loading = bridge("/api/archive/list", { root }, AbortSignal.timeout(8000))
    .then(data => {
      if (!sameRoot()) return;
      archiveEntries = data.entries || [];
      archiveDirs = data.dirs || [];
      archiveScratch = data.scratch || null;
      // 站着的那一层在别处被删了：退回根
      if (libraryDir && !archiveDirs.some(dir => dir.path === libraryDir)) libraryDir = "";
    })
    .catch(error => {
      if (sameRoot() && archiveEntries === null) toast(t`卷宗目录不可用：${String(error.message || error).slice(0, 80)}`);
    })
    .finally(() => {
      if (archiveLoading !== loading) return;
      archiveLoading = null;
      if (!sameRoot()) return;
      renderLibraryCount();
      if (view === "library") renderLibrary();
      // 答末的成品条：卷宗里删掉的那几件标成「已移出卷宗」
      syncDeliverables();
    });
  archiveLoading = loading;
  return loading;
}

// ---------- 件图：每一件画成一张右上折角的小纸，纸面上的记号分出是什么；夹与分组是一只布面小函 ----------
// 记号借项目里现成的专色（码 花青、表 石绿、文书 朱、演示 泥金、网页 青绿、音 黛、影 胭脂），纸面淡染一层：
// 先按颜色分大类，再看形状。见 设计稿/17-卷宗包边与件图（落选：一律墨色——列表里十来像素，文、码、文书分不开）
// 纸面 16×20，记号画在 3.5–13 × 7–17 之间
const FIGURE_MARKS = {
  text: `<path class="m" d="M3.8 8.3H12.5M3.8 10.8H12.5M3.8 13.3H12.5M3.8 15.8H9"/>`,
  code: `<path class="m" d="M3.8 8.3H8.5M5.8 10.8H12.3M5.8 13.3H10.5M3.8 15.8H6.8"/>`,
  table: `<path class="m" d="M3.5 7.5H12.8V16.5H3.5ZM3.5 10.5H12.8M3.5 13.5H12.8M7.2 7.5V16.5"/>`,
  doc: `<path class="m bold" d="M3.8 8.2H9.5"/><path class="m" d="M3.8 11H12.5M3.8 13.4H12.5M3.8 15.8H10.5"/>`,
  slides: `<path class="m" d="M3.3 8.2H12.8V14.2H3.3Z"/><path class="m" d="M6 16.4H10.2"/>`,
  html: `<path class="m" d="M3.3 7.5H12.8V16.8H3.3ZM3.3 9.6H12.8"/><path class="m" d="M5 12H11M5 14.4H9"/>`,
  audio: `<path class="m" d="M4 11.2V13.2M6 9.2V15.2M8.1 10.4V14M10.2 8.4V16M12.2 10.8V13.6"/>`,
  video: `<path class="f" d="M6.4 9.4L10.4 12.2L6.4 15ZM3 8h1.2v1.2H3zM3 10.9h1.2v1.2H3zM3 13.8h1.2v1.2H3zM12.1 8h1.2v1.2h-1.2zM12.1 10.9h1.2v1.2h-1.2zM12.1 13.8h1.2v1.2h-1.2z"/>`,
  zip: `<path class="m" d="M8.2 1.2V3M8.2 4.4V6.2M8.2 7.6V9.4M7 10.6H9.4V14.4H7Z"/>`
};
/** 一件的小图：图片就是它自己的缩略（file 是那件文件），别的按类画记号。
 * state 只在工作区「改动」那一面给：add / mod / del / missing 换成石绿 / 泥金 / 朱 / 灰（见 styles/56-stage/60-work.css） */
function fileFigure(name, file = "", state = "") {
  const figure = fileKind(name).figure,
    mark = state ? ` data-state="${state}"` : "";
  if (figure === "image" && file)
    return `<span class="fi fi-thumb"${mark} aria-hidden="true"><img src="${escapeHtml(localFileUrl(file))}" alt="" loading="lazy"></span>`;
  return `<svg class="fi" data-figure="${figure}"${mark} viewBox="0 0 16 20" aria-hidden="true"><path class="body" d="M1 .5H11L15.5 5V19.5H1Z"/><path class="fold" d="M11 .5V5H15.5Z"/>${FIGURE_MARKS[figure] || ""}</svg>`;
}
function caseFigure() {
  return `<svg class="fi" viewBox="0 0 16 20" aria-hidden="true"><rect class="case" x="1" y=".5" width="14.5" height="19"/><rect class="slip" x="4" y="3" width="4" height="11.5"/></svg>`;
}

function openLibrary() {
  closeSidePanel();
  persistDraft();
  rememberScrollPosition();
  view = "library";
  render();
  void refreshArchive();
  if (isMobile()) toggleSidebar(true);
  setTimeout(() => $("#librarySearch").focus(), 0);
}
function closeLibrary() {
  view = "chat";
  render();
}
function libraryTotal() {
  return (archiveEntries || []).length;
}
function renderLibraryCount() {
  const total = libraryTotal();
  $("#libraryCount").textContent = total ? String(total) : "";
}
// 名目一格：平时是名字（平铺查找时下注所在的那一层），改名时换成一个输入框
function libraryNameCell(item, where = "") {
  if (libraryRenaming === item.path)
    return `<span class="strip-name"><input class="strip-rename" value="${escapeHtml(item.name)}" maxlength="200" spellcheck="false" autocomplete="off" aria-label="${t(`新名称`)}"></span>`;
  return `<span class="strip-name"><strong title="${escapeHtml(item.path)}">${escapeHtml(item.name)}</strong>${where ? `<small>${escapeHtml(where)}</small>` : ""}</span>`;
}
// 条尾的几样动作各是一枚笔意小画，名字写在 title 与 aria-label 里；预览不另设一枚——点条子即是预览（图进看图，余者进预览器）
const STRIP_ACTS = /** @type {Record<string, [string, string]>} */ ({
  download: ["download", "下载"],
  rename: ["edit", "改名"],
  remove: ["strike", "删除"]
});
/** @param {string[]} actions */
function stripActs(...actions) {
  return `<span class="strip-acts">${actions
    .map(action => {
      const [icon, label] = STRIP_ACTS[action];
      return `<button type="button"${action === "remove" ? ` class="danger"` : ""} data-library-action="${action}" title="${t(label)}" aria-label="${t(label)}">${brushIcon(icon)}</button>`;
    })
    .join("")}</span>`;
}
// 卷宗与工作区共用四列的外壳；名称、数量及操作仍由各自的视图提供。
/** @param {string} figure @param {string} name @param {string} detail @param {string} when @param {string} [actions] */
function fileStripCells(figure, name, detail, when, actions = "") {
  return `<span>${figure}</span>${name}${detail}<span class="strip-date"><span class="strip-when">${escapeHtml(when)}</span>${actions}</span>`;
}
function libraryRowHtml(file, showDir = true) {
  const path = escapeHtml(file.path),
    renaming = libraryRenaming === file.path;
  return `<div class="strip file" data-library-disk="${path}" data-library-item="${path}" draggable="${!renaming}" tabindex="0">${fileStripCells(
    fileFigure(file.name, archiveFile(file.path)),
    libraryNameCell(file, showDir ? parentDir(file.path) : ""),
    `<span>${formatFileSize(file.size)}</span>`,
    formatDay(file.modifiedAt),
    stripActs("download", "rename", "remove")
  )}</div>`;
}
/** 卷宗、工作区共用的数量栏；没取到数量就留空，真正的零才显示「空」。
 * @param {number} [files] @param {number} [folders] */
function folderCountNote(files, folders) {
  if (files === undefined || folders === undefined) return "";
  return files || folders ? [t`${files} 件`, folders ? t`${folders} 夹` : ""].filter(Boolean).join(" · ") : t("空");
}
// 一个夹：里头共几件（连同更深的层）、有几个子夹、最近一件的日子
function libraryFolderHtml(dir) {
  const inside = (archiveEntries || []).filter(file => file.path.startsWith(`${dir.path}/`)),
    subs = archiveDirs.filter(other => parentDir(other.path) === dir.path).length,
    latest = inside.reduce((last, file) => (file.modifiedAt > last ? file.modifiedAt : last), ""),
    note = folderCountNote(inside.length, subs),
    path = escapeHtml(dir.path),
    renaming = libraryRenaming === dir.path;
  return `<div class="strip dir" role="button" tabindex="0" data-library-dir="${path}" data-library-item="${path}" draggable="${!renaming}" title="${t`打开 ${escapeHtml(dir.name)}`}">${fileStripCells(
    caseFigure(),
    libraryNameCell(dir),
    `<span class="strip-note">${note}</span>`,
    latest ? formatDay(latest) : "",
    stripActs("rename", "remove")
  )}</div>`;
}
// 路径：卷宗 › 课程 › 深度学习。点哪一级回哪一级；各级也接得住拖来的条子（挪回上一层）
function renderLibraryCrumbs(show) {
  const crumbs = $("#libraryCrumbs");
  crumbs.classList.toggle("hidden", !show);
  if (!show) return (crumbs.innerHTML = "");
  if (!libraryDir) return (crumbs.innerHTML = `<span class="here">${t(`卷宗`)}</span>`);
  const parts = libraryDir.split("/");
  crumbs.innerHTML = `<button type="button" data-library-dir="">${t(`卷宗`)}</button>${parts
    .map((part, index) =>
      index === parts.length - 1
        ? `<span class="sep" aria-hidden="true">›</span><span class="here">${escapeHtml(part)}</span>`
        : `<span class="sep" aria-hidden="true">›</span><button type="button" data-library-dir="${escapeHtml(parts.slice(0, index + 1).join("/"))}">${escapeHtml(part)}</button>`
    )
    .join("")}`;
}
function enterLibraryDir(dir) {
  libraryDir = dir;
  libraryRenaming = "";
  renderLibrary();
  $("#library").scrollTop = 0;
}
// 重画卷宗时改名框还在写：把写到一半的字与选区带过去（后台刷新卷宗不该冲掉它）
let libraryRepainting = false;
function renderLibrary() {
  const query = libraryQuery.trim().toLowerCase(),
    // 逐层看；一旦查找，就跨各层平铺，名字下注它所在的那一层
    browsing = !query;
  const diskItems = browsing
      ? (archiveEntries || []).filter(file => parentDir(file.path) === libraryDir)
      : (archiveEntries || []).filter(file => String(file.name).toLowerCase().includes(query)),
    folders = browsing
      ? archiveDirs.filter(dir => parentDir(dir.path) === libraryDir).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
      : [];
  renderLibraryCrumbs(browsing);
  const total = libraryTotal(),
    bytes = (archiveEntries || []).reduce((sum, file) => sum + Number(file.size || 0), 0);
  $("#libraryCountText").textContent = total ? t`现存 ${total} 件 · ${formatFileSize(bytes)}` : "";
  $("#libraryLead").innerHTML = `<span title="${escapeHtml(archiveDir())}">${escapeHtml(archiveDir())}</span>${
    archiveScratch?.count
      ? `<span class="library-scratch">${t`草稿 ${archiveScratch.count} 处 · ${formatFileSize(archiveScratch.bytes)}`}${archiveScratch.truncated ? t("（部分统计）") : ""}<button type="button" id="libraryCleanScratch" title="${t`清理模型留下的脚本与中间文件（${escapeHtml(bootstrap.work?.scratch || ".草稿")}）`}">${t(`清理`)}</button></span>`
      : ""
  }`;
  $("#libraryCleanScratch")?.addEventListener("click", () => void cleanScratch(null));
  // 只接回正改着的那一件的字：上一件改完失焦、桥接还没回话时它的输入框还在页上，紧接着点了另一件的改名，不能把上一件的新名带过去
  const draft = /** @type {HTMLInputElement|null} */ ($("#libraryGrid .strip-rename")),
    kept = draft?.closest("[data-library-item]")?.getAttribute("data-library-item") === libraryRenaming && {
      value: draft.value,
      start: draft.selectionStart,
      end: draft.selectionEnd,
      focused: document.activeElement === draft
    };
  // 簿头「名目」左边一枚 ‹ 回上一层（在根上不显）；它也接得住拖来的条子
  const back =
    browsing && libraryDir
      ? `<button type="button" class="strip-back" data-library-dir="${escapeHtml(parentDir(libraryDir))}" title="${t(`回上一层`)}" aria-label="${t(`回上一层`)}">‹</button>`
      : "";
  libraryRepainting = true;
  $("#libraryGrid").innerHTML =
    folders.length || diskItems.length
      ? `<div class="strip-cols"><span>${back}</span><span>${t(`名目`)}</span><span>${t(`大小`)}</span><span>${t(`日期`)}</span></div>${folders.map(libraryFolderHtml).join("")}${diskItems
          .map(file => libraryRowHtml(file, !browsing))
          .join("")}`
      : `${back ? `<div class="strip-cols"><span>${back}</span></div>` : ""}<div class="library-empty">${
          browsing && libraryDir
            ? t("此夹尚空") + "<br>" + t("拖入文件即收于此夹")
            : total
              ? t("没有匹配的卷宗")
              : archiveEntries === null
                ? t("正在翻开卷宗…")
                : t("卷宗尚空") + "<br>" + t("拖入文件即收入")
        }</div>`;
  libraryRepainting = false;
  const field = /** @type {HTMLInputElement|null} */ ($("#libraryGrid .strip-rename"));
  if (!field) return;
  if (kept) {
    field.value = kept.value;
    if (kept.focused) {
      field.focus();
      field.setSelectionRange(kept.start, kept.end);
    }
  } else {
    // 刚起的改名：选中名字里扩展名之前的那段
    field.focus();
    const dot = field.value.lastIndexOf(".");
    field.setSelectionRange(0, dot > 0 && !archiveDirs.some(dir => dir.path === libraryRenaming) ? dot : field.value.length);
  }
}
function startLibraryRename(path) {
  libraryRenaming = path;
  renderLibrary();
}
// 改名落定：名字没变就只收起输入框；变了交给桥接（同一层已有同名则报错，不悄悄换名）
async function commitLibraryRename(value) {
  const path = libraryRenaming;
  libraryRenaming = "";
  const name = String(value || "").trim();
  if (!path || !name || name === path.split("/").pop()) return renderLibrary();
  const scope = bootstrap.store,
    root = archiveDir();
  try {
    const moved = await bridge("/api/archive/move", { root, path, name }, AbortSignal.timeout(20000));
    if (scope !== bootstrap.store || root !== archiveDir()) return;
    rebaseDeliverables(path, moved.path);
  } catch (error) {
    toast(t`改名失败：${String(error.message || error).slice(0, 80)}`);
  }
  await refreshArchive();
}
function cancelLibraryRename() {
  libraryRenaming = "";
  renderLibrary();
}
// 新建夹：落在此刻这一层，建好即就地起名。正在查找时先收起，不然新夹不在眼前
async function newArchiveFolder() {
  const scope = bootstrap.store,
    root = archiveDir();
  try {
    const made = await bridge("/api/archive/mkdir", { root, dir: libraryDir, name: t("新建夹") }, AbortSignal.timeout(8000));
    if (scope !== bootstrap.store || root !== archiveDir()) return;
    libraryQuery = "";
    /** @type {HTMLInputElement} */ ($("#librarySearch")).value = "";
    libraryRenaming = made.path;
    await refreshArchive();
  } catch (error) {
    toast(t`新建失败：${String(error.message || error).slice(0, 80)}`);
  }
}
/** dir：落进卷宗的哪一层，缺省为根（导出、附件上的「藏」都落在根上；卷宗页上拖入的落在此刻所在的那一层） @param {string} name @param {Blob} body 原件 */
async function putArchiveFile(name, body, dir = "", root = archiveDir()) {
  return bridgeUpload("/api/archive/put", { root, name, dir }, body, AbortSignal.timeout(120000));
}
// 答末成品条记的是路径：卷宗里的件挪了、改了名，或它所在的夹挪了、改了名，条子跟着改，不然就成了「已移出卷宗」
function rebaseDeliverables(from, to) {
  if (from === to) return;
  for (const c of store.conversations)
    for (const message of allMessages(c))
      for (const file of message.deliverables || [])
        if (!file.root && (file.path === from || file.path.startsWith(`${from}/`))) {
          file.path = to + file.path.slice(from.length);
          file.name = file.path.split("/").pop();
          markDirty(c.id);
        }
  saveStoreSoon();
}
// 条子拖到夹上、或拖回路径里的上一级：挪进那一层（件与夹一样）；那一层有同名的就另取名
async function moveArchiveItem(path, dir) {
  if (parentDir(path) === dir || dir === path) return;
  if (dir.startsWith(`${path}/`)) return toast(t("夹不能移入其自身"));
  const scope = bootstrap.store,
    root = archiveDir();
  try {
    const moved = await bridge("/api/archive/move", { root, path, dir }, AbortSignal.timeout(20000)),
      renamed = moved.name !== path.split("/").pop();
    if (scope !== bootstrap.store || root !== archiveDir()) return;
    rebaseDeliverables(path, moved.path);
    toast(t`已移入「${dir ? dir.split("/").pop() : t("卷宗")}」${renamed ? t`，同名已有，改作 ${moved.name}` : ""}`);
  } catch (error) {
    toast(t`移动失败：${String(error.message || error).slice(0, 80)}`);
  }
  await refreshArchive();
}
// 清草稿：给对话则只清它那一处（删对话时顺手），不给则整个 .草稿 目录（卷宗页上的「清理」）
/** @param {Conversation} conversation */
async function cleanScratch(conversation) {
  if (conversation && isWork(conversation)) return;
  if (
    !conversation &&
    !(await askConfirm({ title: t("清理全部草稿？"), body: t("模型在卷宗里留下的脚本与中间文件将被删除，成品不受影响。"), ok: t("清理") }))
  )
    return;
  try {
    await bridge(
      "/api/archive/clean",
      { root: archiveDir(), id: conversation ? scratchRel(conversation).split("/").pop() : "" },
      AbortSignal.timeout(30000)
    );
    if (!conversation) {
      toast(t("草稿已清理"));
      await refreshArchive();
    }
  } catch (error) {
    if (!conversation) toast(t`清理失败：${String(error.message || error).slice(0, 80)}`);
  }
}
async function addLibraryFiles(fileList, dir = libraryDir) {
  await storeLibraryFiles({ items: Array.from(fileList || []).map(file => ({ file, dir })), root: archiveDir(), targetDir: dir });
}
/** @param {{ items: { file: File, dir: string }[], root?: string, targetDir?: string, folders?: number }} options */
async function storeLibraryFiles({ items, root = archiveDir(), targetDir = libraryDir, folders = 0 }) {
  let added = 0;
  for (const { file, dir } of items) {
    if (file.size > MAX_FILE_BYTES) {
      toast(t`${file.name} 超过 ${limitLabel(MAX_FILE_BYTES)}，未收入`);
      continue;
    }
    try {
      await putArchiveFile(file.name, file, dir, root);
      added += 1;
    } catch (error) {
      toast(t`${file.name} 收入失败：${String(error.message || error).slice(0, 60)}`);
    }
  }
  await refreshArchive();
  // 完成时若已离开原卷宗或原目录，网格看不到这批改动，才报一次数。
  if (view !== "library" || root !== archiveDir() || targetDir !== libraryDir) {
    // 只建了夹没收入件（空夹、或者件全没过）时，别缀上「0 件」
    if (folders && added) toast(t`已收入 ${folders} 个夹、${added} 件`);
    else if (folders) toast(t`已收入 ${folders} 个夹`);
    else if (added) toast(t`已收入 ${added} 件`);
  }
}
// ---------- 拖进文件夹 ----------
// 浏览器交来的 files 里，文件夹只是一个读不出内容的空条目：得在 drop 当下从 items 取出条目（过了这一刻就取不到了），再一层层往下走
/** @param {DataTransfer} data @returns {FileSystemEntry[]} */
function droppedEntries(data) {
  return Array.from(data.items || [])
    .map(item => (item.kind === "file" ? item.webkitGetAsEntry?.() : null))
    .filter(entry => !!entry);
}
/** @param {FileSystemDirectoryEntry} entry @returns {Promise<FileSystemEntry[]>} 一次只给一批（Chromium 一百条），读到空为止 */
async function folderChildren(entry) {
  const reader = entry.createReader(),
    all = [];
  for (;;) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) return all;
    all.push(...batch);
  }
}
/** @param {FileSystemFileEntry} entry @returns {Promise<File>} */
const entryFile = entry => new Promise((resolve, reject) => entry.file(resolve, reject));
// 收进卷宗：夹照原样建（同名的另取名，与文件一样不覆盖），文件落进各自的夹。点开头的（.git、.DS_Store）跳过——卷宗里它们本就是藏着的
/** @param {FileSystemEntry[]} entries */
async function addLibraryEntries(entries, targetDir = libraryDir) {
  // 一批拖入固定落点；枚举目录、读取文件期间，人可以继续翻卷宗或更换存储位置。
  const root = archiveDir();
  /** @type {{ file: File, dir: string }[]} */
  const items = [];
  let folders = 0;
  const walk = async (/** @type {FileSystemEntry} */ entry, /** @type {string} */ dir) => {
    if (entry.name.startsWith(".")) return;
    if (entry.isFile) return void items.push({ file: await entryFile(/** @type {FileSystemFileEntry} */ (entry)), dir });
    const made = await bridge("/api/archive/mkdir", { root, dir, name: entry.name }, AbortSignal.timeout(20000));
    folders += 1;
    for (const child of await folderChildren(/** @type {FileSystemDirectoryEntry} */ (entry))) await walk(child, made.path);
  };
  try {
    for (const entry of entries) await walk(entry, targetDir);
  } catch (error) {
    toast(t`文件夹未能收入：${String(/** @type {any} */ (error).message || error).slice(0, 80)}`);
  }
  await storeLibraryFiles({ items, root, targetDir, folders });
}
// 附件拖到明确的目录：复用收入原件的接口，同名另取名。
async function saveDraggedAttachment(id, root = archiveDir()) {
  const metadata =
    pendingAttachments.find(file => file.id === id) ||
    store.conversations
      .flatMap(allMessages)
      .flatMap(m => m.attachments || [])
      .find(file => file.id === id);
  const body = metadata && (await attachmentBody(id));
  if (!body) return toast(t("附件原件已找不到"));
  try {
    const saved = await putArchiveFile(metadata.name, body, "", root);
    if (root !== archiveDir()) return toast(t`${saved.name} 已收入「${pathTail(root)}」`);
    void refreshArchive();
    // 收入的是卷宗根目录：卷宗页正列着根目录时不另说，格子里的新件已经在那儿了
    if (view !== "library" || libraryDir) toast(t`${saved.name} 已收入卷宗`);
  } catch (error) {
    toast(t`收入失败：${String(error.message || error).slice(0, 80)}`);
  }
}
// 删一项：夹连同里头的一并删，可见列表不是完整的磁盘清单。
async function removeArchiveItem(path) {
  const root = archiveDir(),
    scope = bootstrap.store,
    dir = archiveDirs.find(item => item.path === path);
  let ask = { title: t("删除这件卷宗？"), body: t`将从本机目录删除「${path}」，无法撤销。`, ok: t("删除") };
  if (dir) {
    ask = {
      title: t`删除夹「${dir.name}」？`,
      body: t("将从本机目录删除这个夹及其中全部内容（含隐藏项），无法撤销。"),
      ok: t("删除")
    };
  }
  if (!(await askConfirm(ask)) || scope !== bootstrap.store || root !== archiveDir()) return;
  try {
    await bridge("/api/archive/remove", { root, path }, AbortSignal.timeout(20000));
    toast(t("已删除"));
  } catch (error) {
    toast(t`删除失败：${String(error.message || error).slice(0, 80)}`);
  }
  await refreshArchive();
}
function canPlaceAttachment(size, attachments = pendingAttachments) {
  if (attachments.length >= 10) return toast(t("一次最多置入 10 件附件")), false;
  if (size > MAX_FILE_BYTES) return toast(t`单个附件不超过 ${limitLabel(MAX_FILE_BYTES)}`), false;
  return true;
}
// 磁盘上的卷宗置于案上：取回原件，按普通附件收进浏览器（图片、可提取的文档照常处理）
async function placeFromArchive(path) {
  const key = draftKey(),
    sourceView = view,
    root = archiveDir();
  let entry = (archiveEntries || []).find(file => file.path === path);
  if (!entry) {
    await refreshArchive();
    entry = (archiveEntries || []).find(file => file.path === path);
  }
  if (!entry) return toast(t("卷宗里已没有这件"));
  if (!canPlaceAttachment(entry.size, draftKey() === key ? pendingAttachments : draftRecord(key).attachments)) return;
  await placeLocalFile(joinFile(root, path), key, entry.name, sourceView);
}
// 成品、工作文件、卷宗文件都走既有原件读取与附件接入。正文链接先按点击时的规矩找件，读的过程中换页也不换落点。
/** @typedef {{ raw: string, name: string, anchor: RefAnchor }} DraggedRef */
/** @param {string | DraggedRef} source */
async function placeLocalFile(source, key = draftKey(), name = "", sourceView = view) {
  const targetAttachments = () => (draftKey() === key ? pendingAttachments : draftRecord(key).attachments);
  if (!canPlaceAttachment(0, targetAttachments())) return;
  try {
    const path = typeof source === "string" ? source : (await locateRef(source.raw, source.name, source.anchor))?.file;
    if (!path) return toast(t`找不到「${typeof source === "string" ? source : source.name}」`);
    name ||= path.split("/").pop();
    // 下载入口才给原件；预览可能换壳、只保留部分视频与音轨。
    const response = await fetch(localFileUrl(path, true), { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw Error(t("取回失败"));
    const length = Number(response.headers.get("content-length"));
    if (!canPlaceAttachment(length, targetAttachments())) {
      void response.body?.cancel().catch(() => {});
      return;
    }
    const blob = await response.blob();
    if (!canPlaceAttachment(blob.size, targetAttachments())) return;
    const file = new File([blob], name, { type: blob.type || "" });
    if (!placeAttachment(key, await ingestFile(file))) return;
    if (draftKey() !== key || view !== sourceView) return toast(t`${name} 已置于原对话的案上`);
    persistDraft();
    if (view === "library") closeLibrary();
    else renderAttachments();
    toast(t`${name} 已置于案上`);
    setTimeout(() => (currentConversation() ? $("#chatInput") : $("#welcomeInput")).focus(), 0);
  } catch (error) {
    toast(t`置入失败：${String(error.message || error).slice(0, 80)}`);
  }
}

// 卷宗：收入、新建夹、检索、条上的动作与就地改名；整页拖入文件；正文里指向卷宗文件的链接与答末的成品卡
function bindLibraryEvents() {
  $("#fileInput").onchange = handleFiles;
  $("#libraryAdd").onclick = () => $("#libraryFileInput").click();
  $("#libraryNewDir").onclick = () => void newArchiveFolder();
  $("#libraryFileInput").onchange = async e => {
    await addLibraryFiles(e.target.files);
    e.target.value = "";
  };
  $("#librarySearch").addEventListener("input", e => {
    libraryQuery = e.target.value;
    renderLibrary();
  });
  $("#libraryCrumbs").addEventListener("click", e => {
    const crumb = e.target.closest("[data-library-dir]");
    if (crumb) enterLibraryDir(crumb.dataset.libraryDir);
  });
  // 一件：点条子即预览（图进看图，同此刻列着的图一起左右翻；余者进预览器）；一夹：点条子即入。条尾悬停露出的几样动作另算
  const openItem = (row, trigger = row) => {
    if (row.dataset.libraryDisk === undefined) return enterLibraryDir(row.dataset.libraryDir);
    const path = row.dataset.libraryDisk,
      images = [...$("#libraryGrid").querySelectorAll("[data-library-disk]")]
        .map(item => /** @type {HTMLElement} */ (item).dataset.libraryDisk)
        .filter(item => fileKind(item).group === "image");
    fileKind(path).group === "image"
      ? openArchiveImage(path, trigger, images)
      : void openFileViewer({ file: archiveFile(path) }, "", trigger);
  };
  $("#libraryGrid").addEventListener("click", e => {
    if (e.target.closest(".strip-rename")) return;
    const button = e.target.closest("[data-library-action]"),
      row = e.target.closest("[data-library-item]");
    if (button && row) {
      const path = row.dataset.libraryItem,
        action = button.dataset.libraryAction;
      if (action === "download") downloadFile(archiveFile(path));
      else if (action === "rename") startLibraryRename(path);
      else if (action === "remove") void removeArchiveItem(path);
      return;
    }
    const back = e.target.closest(".strip-back");
    if (back) return enterLibraryDir(back.dataset.libraryDir);
    if (row) openItem(row);
  });
  $("#libraryGrid").addEventListener("keydown", e => {
    const field = e.target.closest?.(".strip-rename");
    if (field) {
      if (e.key === "Enter") {
        e.preventDefault();
        void commitLibraryRename(field.value);
      } else if (e.key === "Escape") {
        e.stopPropagation();
        cancelLibraryRename();
      }
      return;
    }
    const row = e.target.matches?.("[data-library-item]") ? e.target : null;
    if (!row) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openItem(row);
      if (row.dataset.libraryDisk === undefined) $("#libraryGrid .strip")?.focus();
    } else if (e.key === "F2") {
      e.preventDefault();
      startLibraryRename(row.dataset.libraryItem);
    } else if (e.key === "Delete") {
      e.preventDefault();
      void removeArchiveItem(row.dataset.libraryItem);
    }
  });
  // 改名框失了焦即落定；重画时换掉的旧框不算
  $("#libraryGrid").addEventListener(
    "blur",
    e => {
      if (e.target.matches?.(".strip-rename") && libraryRenaming && !libraryRepainting) void commitLibraryRename(e.target.value);
    },
    true
  );
  // 卷宗里的条子（件或夹）拖到夹上、路径里的上一级或簿头的 ‹ 上即挪进去：落点提亮，松手就挪
  const library = $("#library"),
    dropTarget = event =>
      Array.from(event.dataTransfer?.types || []).includes(ARCHIVE_DRAG) ? event.target.closest?.("#library [data-library-dir]") : null,
    clearDropMark = () => library.querySelectorAll(".drop-over").forEach(node => node.classList.remove("drop-over"));
  library.addEventListener("dragstart", event => {
    const row = event.target.closest?.("[data-library-item]");
    if (!row) return;
    event.dataTransfer.setData(ARCHIVE_DRAG, row.dataset.libraryItem);
    event.dataTransfer.effectAllowed = row.dataset.libraryDisk === undefined ? "move" : "copyMove";
  });
  library.addEventListener("dragover", event => {
    const target = dropTarget(event);
    if (!target) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (!target.classList.contains("drop-over")) {
      clearDropMark();
      target.classList.add("drop-over");
    }
  });
  library.addEventListener("dragleave", event => {
    const target = dropTarget(event);
    if (target && !target.contains(event.relatedTarget)) target.classList.remove("drop-over");
  });
  library.addEventListener("dragend", clearDropMark);
  library.addEventListener("drop", event => {
    const target = dropTarget(event);
    clearDropMark();
    if (!target) return;
    event.preventDefault();
    void moveArchiveItem(event.dataTransfer.getData(ARCHIVE_DRAG), target.dataset.libraryDir);
  });
  // 页内拖动只认自己的来源和明确落点，不把浏览器原生图片拖动误认成外部文件。
  let dragHideTimer = null,
    dragFromPage = false,
    draggedAttachment = "",
    draggedArchiveFile = "";
  /** @type {string | DraggedRef} */
  let draggedLocalFile = "";
  /** @type {ReturnType<typeof selectionAnchor>} */
  let draggedQuote = null;
  let quoteConversation = "";
  /** @type {Element|null} */
  let markedTarget = null;
  /** @param {DragEvent} event */
  const closest = (event, selector) => (event.target instanceof Element ? event.target.closest(selector) : null);
  /** @param {Element|null} target */
  const markTarget = target => {
    if (markedTarget === target) return;
    markedTarget?.classList.remove("drop-over");
    markedTarget = target;
    markedTarget?.classList.add("drop-over");
  };
  const hideDropVeil = () => {
    clearTimeout(dragHideTimer);
    $("#dropVeil").classList.add("hidden");
    markTarget(null);
  };
  const clearFileDrag = () => {
    dragFromPage = false;
    draggedAttachment = "";
    draggedArchiveFile = "";
    draggedLocalFile = "";
    draggedQuote = null;
    quoteConversation = "";
    hideDropVeil();
  };
  window.addEventListener("dragstart", event => {
    dragFromPage = true;
    const attachment = /** @type {HTMLElement|null} */ (closest(event, ATTACHMENT_CARD)),
      archive = /** @type {HTMLElement|null} */ (closest(event, "#library [data-library-disk][draggable=true]"));
    draggedAttachment = attachment?.dataset.dragAttachment || "";
    draggedArchiveFile = archive?.dataset.libraryDisk || "";
    if (!event.dataTransfer) return;
    if (draggedAttachment) {
      event.dataTransfer.setData(ATTACHMENT_DRAG, draggedAttachment);
      event.dataTransfer.effectAllowed = "copy";
      return;
    }
    if (draggedArchiveFile) return;
    const selected = getSelection()?.toString().trim(),
      picked = selected && event.dataTransfer.getData("text/plain").trim() === selected ? selectionAnchor() : null;
    if (picked) {
      draggedQuote = picked;
      quoteConversation = currentId || "";
      event.dataTransfer.setData(QUOTE_DRAG, picked.messageId);
      event.dataTransfer.effectAllowed = "copy";
      return;
    }
    const deliver = /** @type {HTMLElement|null} */ (closest(event, ".deliver-file[data-deliver]:not(.missing)")),
      image = /** @type {HTMLElement|null} */ (closest(event, "[data-open-file]")),
      link = /** @type {HTMLElement|null} */ (closest(event, ":is(.markdown, .trail-note, .sub-report) a[data-file]")),
      change = /** @type {HTMLElement|null} */ (closest(event, "#messages [data-change-path]"));
    draggedLocalFile = deliver?.dataset.deliver || image?.dataset.openFile || "";
    // 在来源还在眼前时定落脚处，松手后才查盘；那时可能已打开另一段对话。
    if (!draggedLocalFile && link) draggedLocalFile = { raw: link.dataset.path, name: link.dataset.file, anchor: refAnchor(link) };
    if (!draggedLocalFile && change) {
      // 新的改动记录已经是绝对路径，不再拼一次根；旧的相对路径只在原步骤落脚处明确时解析。
      const path = slashed(change.dataset.changePath || "");
      if (/^(?:[a-z]:\/|\/)/i.test(path)) draggedLocalFile = path;
      else if (path) {
        const conversation = currentConversation(),
          messageId = change.closest("[data-message]")?.getAttribute("data-message"),
          message = conversation && allMessages(conversation).find(m => m.id === messageId),
          roots = new Set(
            (message ? allSteps(message) : [])
              .filter(step => step.status === "done" && step.change?.path === change.dataset.changePath)
              .map(step => step.root)
          ),
          root = roots.size === 1 ? [...roots][0] : "";
        if (root) draggedLocalFile = joinFile(root, path);
      }
    }
    if (draggedLocalFile) {
      event.dataTransfer.setData(LOCAL_FILE_DRAG, "1");
      event.dataTransfer.effectAllowed = "copy";
    }
  });
  window.addEventListener("dragend", clearFileDrag);
  /** @param {DragEvent} event */
  const types = event => Array.from(event.dataTransfer?.types || []);
  /** @param {DragEvent} event */
  const hasDraggedFiles = event => !dragFromPage && types(event).includes("Files");
  // 附件找目录，文件找案或对话，正文引文只落当前案；不在这些落点的页内拖动不执行文件操作。
  /** @param {DragEvent} event */
  const internalTarget = event => {
    if (!dragFromPage) return null;
    if (draggedAttachment && types(event).includes(ATTACHMENT_DRAG))
      return closest(event, "#openLibrary, #history [data-repo-toggle], #workdirChip.on");
    if (draggedQuote && quoteConversation === currentId && types(event).includes(QUOTE_DRAG))
      return closest(event, "#composerArea .composer");
    if ((draggedArchiveFile && types(event).includes(ARCHIVE_DRAG)) || (draggedLocalFile && types(event).includes(LOCAL_FILE_DRAG)))
      return closest(event, "#history [data-conversation], #newChat, #composerArea .composer, #welcome .composer");
    return null;
  };
  /** @param {DragEvent} event */
  const externalTarget = event => closest(event, "#openLibrary, #library [data-library-dir]");
  const showDropVeil = () => {
    clearTimeout(dragHideTimer);
    const toLibrary = view === "library";
    $("#dropTitle").textContent = toLibrary ? t("松手，收入卷宗") : t("松手，置于案上");
    $("#dropHint").textContent = toLibrary
      ? libraryDir
        ? t`任何文件 · 落进「${libraryDir.split("/").pop()}」这一层`
        : t("任何文件 · 落到本机的卷宗目录")
      : t`图片、文档与代码文件 · 单件 ${limitLabel(MAX_FILE_BYTES)}`;
    $("#dropVeil").classList.remove("hidden");
  };
  /** @param {DragEvent} event */
  const indicateDrop = event => {
    const external = hasDraggedFiles(event),
      target = external ? externalTarget(event) : internalTarget(event);
    if (!external && !target) {
      if (markedTarget) hideDropVeil();
      return;
    }
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    clearTimeout(dragHideTimer);
    markTarget(target);
    if (target) $("#dropVeil").classList.add("hidden");
    else showDropVeil();
  };
  window.addEventListener("dragenter", indicateDrop);
  window.addEventListener("dragover", indicateDrop);
  window.addEventListener("dragleave", event => {
    if (!hasDraggedFiles(event) && !markedTarget) return;
    clearTimeout(dragHideTimer);
    dragHideTimer = setTimeout(hideDropVeil, 80);
  });
  window.addEventListener("drop", event => {
    const target = /** @type {HTMLElement|null} */ (internalTarget(event)),
      attachment = draggedAttachment,
      path = draggedArchiveFile,
      local = draggedLocalFile,
      quote = draggedQuote,
      external = hasDraggedFiles(event);
    if (target) {
      event.preventDefault();
      clearFileDrag();
      if (attachment) {
        const root =
          target.id === "openLibrary" ? archiveDir() : target.id === "workdirChip" ? welcomeWorkdir() : target.dataset.repoToggle;
        if (root) void saveDraggedAttachment(attachment, root);
        return;
      }
      if (quote) {
        const { rect, quoteOnly, ...picked } = quote;
        getSelection()?.removeAllRanges();
        $("#quoteTip").classList.add("hidden");
        placeQuoteOnDesk(picked);
        return;
      }
      if (target.id === "newChat") target.click();
      else if (target.dataset.conversation && store.conversations.some(c => c.id === target.dataset.conversation))
        openConversation(target.dataset.conversation);
      else if (!target.classList.contains("composer")) return;
      return void (local ? placeLocalFile(local) : placeFromArchive(path));
    }
    if (!external) {
      if (attachment || path || local || quote) event.preventDefault();
      clearFileDrag();
      return;
    }
    event.preventDefault();
    const dest = /** @type {HTMLElement|null} */ (externalTarget(event)),
      entries = droppedEntries(event.dataTransfer),
      dir = dest?.id === "openLibrary" ? "" : (dest?.dataset.libraryDir ?? libraryDir);
    clearFileDrag();
    if (dest || view === "library")
      return void (entries.length ? addLibraryEntries(entries, dir) : addLibraryFiles(event.dataTransfer.files, dir));
    // 案上只放文件：拖来的夹不展开（一个夹动辄几百件），请它进卷宗
    const folders = entries.filter(entry => entry.isDirectory);
    if (folders.length) toast(t("文件夹请拖进卷宗：案上只放文件"));
    const files = Array.from(event.dataTransfer.files).filter(file => !folders.some(entry => entry.name === file.name));
    if (files.length) void addFiles(files);
  });
  // 正文里指向本地文件的链接（模型写的「[报告](报告.md)」）：页面上没有那样的路，点了打开预览（预览里可下载），与答末成品条同一个入口。
  // 答复后又动了手，那段话退进行迹成了 .trail-note，帮手的回报是 .sub-report，同样认。
  // 在预览里点文档内的引用（README 指向另一份）不算从正文点开：留在预览此刻在的那一层，
  // 工作区里就还在工作区里换一份看，不把浮层整个挪到整页上去。
  document.addEventListener("click", async event => {
    const link = event.target.closest(":is(.markdown, .trail-note, .sub-report) a[data-file]");
    if (!link) return;
    event.preventDefault();
    // 点击那一刻的落点与记号：解析要等文件探查（见 15-refs 的 locateRef），等的工夫里人可能换了一份、
    // 关了预览、切了面。任何一次新的预览（开、关、换页签）都会推进 viewerRevision，回来先验还是不是
    // 发起时这一份；换过了就不抢屏，也不报旧提示
    const host = link.closest("#fileViewer") && viewerHost === "stage" && isShown("#fileViewer") ? "stage" : "page",
      revision = viewerRevision,
      name = link.dataset.file,
      target = await locateRef(link.dataset.path, name, refAnchor(link));
    if (!link.isConnected || revision !== viewerRevision) return;
    if (!target) return toast(t`找不到「${name}」`);
    void openFileViewer(target, name, link, host);
  });
  $("#messages").addEventListener("click", event => {
    const more = event.target.closest(".deliver-more");
    if (more) return toggleDeliverables(more);
    // 成品条：点条目即预览（同卷宗点条子、同正文里那个链接），条尾那一枚只管另存；卷宗里已删掉的那件点不得
    const row = /** @type {HTMLElement|null} */ (event.target.closest(".deliver-file[data-deliver]")),
      file = row?.dataset.deliver;
    if (!row || !file) return;
    if (row.classList.contains("missing")) return toast(t("这件已从卷宗移除"));
    if (event.target.closest("[data-deliver-action]")) return downloadFile(file);
    void openFileViewer({ file }, "", row);
  });
  // 条目是 role="button"：Enter 或空格即预览；那枚下载另有它自己的点击
  $("#messages").addEventListener("keydown", event => {
    const row = event.target instanceof HTMLElement && event.target.matches(".deliver-file[role=button]") ? event.target : null,
      file = row?.dataset.deliver;
    if (!row || !file || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    void openFileViewer({ file }, "", row);
  });
}
