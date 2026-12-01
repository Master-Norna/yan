// 言 · 录（记忆）：主模型维护、一类一份、每问带上最新版，与设置页；模型用的工具在 15-tools/40-memory.js
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
// ── 录（记忆）──
// 关于用户的话，按类各成一份全文（偏好、言的开发……），跨对话都带着。一类一份而非一条一事：一条条记时，模型多半另起一条、
// 不去改旧的，越记越碎、越重复；一类一份，要记就得把那一类整份写过，旧的自然并进去。存的仍是 items（一类一项：id、类名、全文），
// 同名的两项读入时并成一项（见 normalizeMemory）。
// 各类仍存全文；有翻记忆工具时按条带标题与开头，每一问现取，同一答内固定。旧无标题正文照样可读。
/** 设置页「记忆」里选着的那一类；null 或已没了即最近动过的那一类 */
let memoryCategoryOpen = null;
/** 设置页右栏正改着这一类的全文 */
let memoryEditing = false;
/**
 * 记忆开关控制带入与记入；预设没挑「记忆与旧谈」这一组的对话不带
 * @param {Conversation} [conversation]
 */
function memoryOn(conversation) {
  const preset = conversation ? presetOf(conversation) : null;
  return store.settings.memoryEnabled !== false && (!preset?.tools || preset.tools.includes("memory"));
}
function memoryChars() {
  return store.memory.items.reduce((sum, item) => sum + item.text.length, 0);
}
function memoryId() {
  let id;
  do {
    id = "m" + Math.random().toString(36).slice(2, 7);
  } while (store.memory.items.some(item => item.id === id));
  return id;
}
// 行内空白收拢，换行留着（一类的全文本就分行写）
function cleanMemoryText(value) {
  return String(value || "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
/** 各类，最近动过的在前 */
function memoryCategories() {
  return [...store.memory.items].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
/** @param {string} name */
function memoryOf(name) {
  return store.memory.items.find(item => item.category === name) || null;
}
/**
 * 写一类的全文：空的即删去这一类，没有这一类即新起；存不存由调用的定
 * @param {string} category @param {string} text
 * @returns {""|"add"|"update"|"delete"}
 */
function writeMemory(category, text) {
  const name = cleanMemoryCategory(category),
    clean = cleanMemoryText(text),
    item = memoryOf(name);
  if (!clean) {
    if (!item) return "";
    store.memory.items = store.memory.items.filter(entry => entry !== item);
    return "delete";
  }
  if (item) {
    if (item.text === clean) return "";
    Object.assign(item, { text: clean, updatedAt: now() });
    return "update";
  }
  store.memory.items.push({ id: memoryId(), category: name, text: clean, updatedAt: now() });
  return "add";
}
function keywordTerms(query) {
  return String(query || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}
/** 这些词是否都出现过。题头与各条消息分开找，不先把它们拼成一整段——一段几 MB 的长对话，
 *  拼一次就是给主线程多备一份全文，而命中多半在前几条就齐了。
 *  与「拼起来再逐个 includes」等价：词是按空白切出来的、本身不含换行，不会恰好跨在两段之间。 */
function hitsAll(title, messages, terms) {
  const left = new Set(terms);
  const scan = piece => {
    const lower = String(piece || "").toLowerCase();
    for (const term of [...left]) if (lower.includes(term)) left.delete(term);
  };
  scan(title);
  for (const message of messages) {
    if (!left.size) break;
    scan(message.content);
  }
  return !left.size;
}
// ── 带进对话 ──
/** 模型读到的一类的版本：删后重建即使正文相同，也不当作旧的一类。 */
function memoryStamp(item) {
  return item ? JSON.stringify([item.id, item.text, item.updatedAt]) : "";
}
// 一类里某一条在本答读到的版本：带上类的 id，删后重建即不算本答读过的那一类
/** @param {MemoryItem} item @param {{ title: string, text: string }} entry */
function memoryEntryStamp(item, entry) {
  return JSON.stringify([item.id, entry.title, entry.text]);
}
// 按条记「读过哪几条」：条数多的一类可以按标题分几次读完，再整类改写。
// 包一层对象，与整类的版本（JSON 数组）区分开
/** @param {MemoryItem} item @param {{ title: string, text: string }[]} entries */
function memoryEntryToken(item, entries) {
  return JSON.stringify({ entries: [...new Set(entries.map(entry => memoryEntryStamp(item, entry)))] });
}
/**
 * 本答是否已把这一类读全：整类给过（token 是那一类的版本），或分几次按标题把每一条都读到了。
 * 条目指纹带着类的 id 与正文，读入之后别处改过任何一条都对不上，照旧交回最新内容重写。
 * @param {MemoryItem|null} item @param {string|undefined} token 本答记下的已读凭据（见 memoryUpdates）
 */
function memoryReadEnough(item, token) {
  // 没有这一类、本答也没记过它：就是新起一类，不受此限；记过它就是说这一类被删了
  if (!item) return !token;
  if (!token) return false;
  if (token === memoryStamp(item)) return true;
  let read;
  try {
    read = JSON.parse(token);
  } catch {
    return false;
  }
  const readEntries = read?.entries;
  return Array.isArray(readEntries) && memoryEntries(item.text).every(entry => readEntries.includes(memoryEntryStamp(item, entry)));
}
/**
 * 本批读到的并进这一答的已读凭据：整类的版本胜过按条记的，两份按条的取并集。
 * 分几次按标题翻同一类时，读过的每一条都得留着，否则后一批会把前一批的覆盖掉。
 * @param {string|undefined} prev @param {string|undefined} next
 */
function mergeMemoryToken(prev, next) {
  if (next === "") return ""; // 交回「此类已删去」：清掉，下一次当新类写
  if (!prev) return next;
  if (!next || prev === next) return prev;
  const parse = value => {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? "whole" : Array.isArray(parsed?.entries) ? parsed.entries : null;
    } catch {
      return null;
    }
  };
  const before = parse(prev),
    after = parse(next);
  if (before === "whole") return prev; // 整类读过，胜过按条记的
  if (after === "whole") return next;
  if (!Array.isArray(before) || !Array.isArray(after)) return next; // 认不出来的旧值以新的为准
  return JSON.stringify({ entries: [...new Set([...before, ...after])] });
}
// 标题只在行首认，兼容原有【标题】、[标题] 及加粗写法；其余文字仍是一类的原件。
const MEMORY_PREVIEW_CHARS = 96;
/** @param {string} text */
function memoryEntries(text) {
  const headings = [...text.matchAll(/^(?:\*\*)?(?:【([^】\r\n]+)】|\[([^\]\r\n]+)\])(?:\*\*)?[ \t]*/gm)],
    entries = [];
  if (!headings.length || headings[0].index > 0) {
    const body = text.slice(0, headings[0]?.index ?? text.length).trim();
    if (body) entries.push({ title: "", body, text: body });
  }
  for (const [i, heading] of headings.entries()) {
    const end = headings[i + 1]?.index ?? text.length;
    entries.push({
      title: (heading[1] || heading[2]).trim(),
      body: text.slice(heading.index + heading[0].length, end).trim(),
      text: text.slice(heading.index, end).trim()
    });
  }
  return entries;
}
/** 只校验新写入的模型正文；不迁移、截断或丢弃用户已存的自由文本。 @param {string} text */
function memoryFormatOk(text) {
  return !text || memoryEntries(text).every(entry => entry.title && entry.body);
}
/** 只有整类确实完整交给模型才登记已读版本。无翻记忆工具时沿用全文。
 * @param {Map<string, string>|null} [seen]
 * @param {boolean} [indexed]
 */
function memoryText(seen = null, indexed = false) {
  seen?.clear();
  let hasPreview = false;
  // 提示按类名稳定排列，设置页仍按最近修改排列。
  const ordered = [...store.memory.items].sort((a, b) => (a.category < b.category ? -1 : a.category > b.category ? 1 : 0));
  const sections = ordered.map(item => {
    const entries = indexed ? memoryEntries(item.text) : [];
    if (!entries.some(entry => entry.body.length > MEMORY_PREVIEW_CHARS)) {
      seen?.set(item.category, memoryStamp(item));
      return "「" + item.category + "」\n" + item.text;
    }
    hasPreview = true;
    const preview = entries
      .map(entry => {
        const body = entry.body.slice(0, MEMORY_PREVIEW_CHARS).replace(/[\uD800-\uDBFF]$/, "");
        return (entry.title ? "【" + entry.title + "】" : "（旧格式）") + body + (body.length < entry.body.length ? "…" : "");
      })
      .join("\n");
    return "「" + item.category + "」\n" + preview;
  });
  if (hasPreview)
    sections.unshift("以下记忆中带省略号的只给开头；用 recall 按类或标题翻阅正文，改写一类前先把它读全（条目多的可以分几次）。");
  return sections.join("\n\n");
}
// 设置页开着「记忆」时，记忆变动要立刻反映出来；正在打字的不打断（重画会把输入框连同已打的字一起冲掉）
function settingsInputFocused() {
  // 正文框、类名框、另起一类的名字框：焦点在这些可编辑处时不重画，不然正打的字连同输入框一起没。
  // 看的是焦点元素自己的标签——closest("#settingsContent") 回来的是设置面板那个容器（DIV），不是输入框
  const active = document.activeElement;
  return !!active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) && !!active.closest?.("#settingsContent");
}
function refreshMemorySettings() {
  if (settingsInputFocused()) return;
  if (settingsTab === "memory" && !$("#settingsModal").classList.contains("hidden")) renderSettings();
}
// 设置页里正编着哪一类的记忆（没在编即空）：别处也改过这一类时，本页正打的字要留住，
// 重画会把输入框连同打的字一起冲掉（见 01-store/20-config.js 的 mergeMemoryItems）
function editingMemoryCategory() {
  if (!memoryEditing || memoryCategoryOpen === null) return "";
  if (settingsTab !== "memory" || $("#settingsModal").classList.contains("hidden")) return "";
  return memoryCategoryOpen;
}
// 全文只认 **加粗**，别的照原样（换行由样式留着）
function memoryRichText(text) {
  return escapeHtml(text).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
}
// 分栏：左一列类目（选着的左缘一道朱、名字加重），末尾「另起一类」；右边这一类的全文，顶上「改」「删去此类」两枚小画。
// 类名与全文平时只读，点「改」才换输入框
function memorySplitHtml(categories, open) {
  const pane = open
    ? `<div class="memory-pane-head">${
        memoryEditing
          ? `<input id="memoryCatName" class="memory-cat-name" value="${escapeHtml(open.category)}" maxlength="24" spellcheck="false" aria-label="${t(`分类名`)}" title="${t(`分类名；与已有分类同名即并为一类`)}">`
          : `<span class="memory-cat-name">${escapeHtml(open.category)}</span>`
      }<span class="memory-day">${escapeHtml(formatDay(open.updatedAt))}</span><span class="memory-spacer"></span><span class="memory-ops"><button type="button" id="editMemory" title="${memoryEditing ? t("完成") : t("修改")}">${brushIcon("edit")}</button><button type="button" id="dropMemoryCat" class="memory-del" title="${t(`删去此类`)}">${brushIcon("strike")}</button></span></div>` +
      `<div class="memory-sheet">${
        memoryEditing
          ? `<textarea class="memory-text" spellcheck="false" placeholder="【…】" aria-label="${t(`记忆内容`)}">${escapeHtml(open.text)}</textarea>`
          : `<div class="memory-body" data-memory-body>${memoryRichText(open.text)}</div>`
      }</div>`
    : `<p class="memory-empty">${t(`尚无记忆`)}</p>`;
  return (
    `<div class="memory-split"><div class="memory-cats">${categories
      .map(
        item =>
          `<button type="button" class="memory-cat${item === open ? " active" : ""}" data-memory-cat="${escapeHtml(item.category)}"><span>${escapeHtml(item.category)}</span></button>`
      )
      .join("")}<button type="button" id="newMemoryCat" class="memory-cat memory-cat-new">${t(`另起一类`)}</button></div>` +
    `<div class="memory-pane">${pane}</div></div>`
  );
}
function memorySettingsHtml() {
  const categories = memoryCategories(),
    on = memoryOn(),
    open = categories.find(item => item.category === memoryCategoryOpen) || categories[0];
  memoryCategoryOpen = open?.category ?? null;
  if (!open) memoryEditing = false;
  return (
    `<div class="settings-head">${brushIcon("memory", "settings-mark")}<h2>${t(`记忆`)}</h2><span class="settings-meta">${t`${categories.length} 类 · ${memoryChars()} 字`}</span></div>` +
    `<div class="setting-row"><div class="setting-copy"><strong>${on ? t("带进对话") : t("未带进对话")}</strong><small>${t("每一问带上最新记忆，由主模型决定记入、更新与忘记")}</small></div><div class="setting-actions">${
      categories.length ? `<button id="clearMemory" class="outline-btn" type="button">${t(`清空记忆`)}</button>` : ""
    }<div class="segmented"><button data-memory-enabled="true" class="${on ? "active" : ""}">${t("开")}</button><button data-memory-enabled="false" class="${on ? "" : "active"}">${t("关")}</button></div></div></div>` +
    memorySplitHtml(categories, open)
  );
}
/** @param {string | null} name @param {boolean} [editing] */
function openMemoryCategory(name, editing = false) {
  const moved = name !== memoryCategoryOpen;
  memoryCategoryOpen = name;
  memoryEditing = editing;
  renderSettings();
  if (moved) $("#settingsContent").scrollTop = 0;
  if (editing) {
    const field = /** @type {HTMLTextAreaElement|null} */ ($("#settingsContent .memory-text"));
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  }
}
// 把一个按钮就地换成一格写类名的输入框：回车、失焦即定，Esc 作罢（交回空字）；只定一回
/** @param {Element} target @param {(typed: string) => void} settle */
function memoryNameField(target, className, settle) {
  const field = document.createElement("input");
  field.className = className;
  field.placeholder = t("新类名");
  field.maxLength = 24;
  target.replaceWith(field);
  field.focus();
  let settled = false;
  const done = keep => {
    if (settled) return;
    settled = true;
    settle(keep ? field.value : "");
  };
  field.addEventListener("keydown", e => {
    if (e.key === "Enter") done(true);
    else if (e.key === "Escape") {
      e.stopPropagation();
      done(false);
    }
  });
  field.addEventListener("blur", () => done(true));
}
// 别处删类时，编辑器仍留着原来的草稿。只有人接着改字或改名才恢复它，单纯打开或完成不复活已删的记忆。
/** @param {MemoryItem} item */
function attachMemoryEdit(item) {
  if (store.memory.items.includes(item)) return;
  const current = memoryOf(item.category);
  if (current) store.memory.items = store.memory.items.map(entry => (entry === current ? item : entry));
  else store.memory.items.push(item);
}
function bindMemoryEvents() {
  const host = $("#settingsContent"),
    item = memoryCategoryOpen === null ? null : memoryOf(memoryCategoryOpen),
    area = /** @type {HTMLTextAreaElement|null} */ (host.querySelector(".memory-text"));
  // 点「完成」与移开焦点走同一次提交：空正文在编辑期间暂留，落定时才删类。
  const finish = () => {
    memoryEditing = false;
    if (area && item && !area.value.trim()) {
      store.memory.items = store.memory.items.filter(entry => entry !== item);
      saveStore();
    }
    renderSettings();
  };
  host
    .querySelectorAll("[data-memory-cat]")
    .forEach(button => button.addEventListener("click", () => openMemoryCategory(button.dataset.memoryCat || null)));
  // 改分类名：改成已有的名字即并入那一类（全文接在那一类后面）
  $("#memoryCatName")?.addEventListener("change", e => {
    const to = cleanMemoryCategory(e.target.value),
      into = memoryOf(to);
    if (!item || to === item.category) return;
    if (into) {
      into.text = cleanMemoryText(`${into.text}\n${item.text}`);
      into.updatedAt = now();
      store.memory.items = store.memory.items.filter(entry => entry !== item);
    } else {
      attachMemoryEdit(item);
      Object.assign(item, { category: to, updatedAt: now() });
    }
    saveStore();
    openMemoryCategory(to);
  });
  $("#memoryCatName")?.addEventListener("keydown", e => e.key === "Enter" && e.target.blur());
  $("#editMemory")?.addEventListener("click", () => (memoryEditing ? finish() : openMemoryCategory(memoryCategoryOpen, true)));
  if (area && item) {
    fitTextarea(area);
    area.addEventListener("input", () => {
      const text = cleanMemoryText(area.value);
      if (text) {
        attachMemoryEdit(item);
        item.text = text;
        item.updatedAt = now();
        saveStoreSoon();
      }
    });
    // 焦点离开即改完、回到只读；挪到头上的小画不算，免得重画吞了那一下点按。改空了即删去这一类
    area.addEventListener("blur", e => {
      if (host.querySelector(".memory-pane-head")?.contains(e.relatedTarget)) return;
      finish();
    });
    area.addEventListener("keydown", e => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      area.blur();
    });
  }
  host.querySelectorAll("[data-memory-enabled]").forEach(button =>
    button.addEventListener("click", () => {
      store.settings.memoryEnabled = button.dataset.memoryEnabled === "true";
      saveStore();
      renderSettings();
    })
  );
  // 另起一类：就地换成输入框写名，回车即起一类、就地写全文；没写就离开，这一类随之消失。写的是已有的名字即打开那一类
  $("#newMemoryCat")?.addEventListener("click", e => {
    memoryNameField(e.currentTarget, "memory-cat memory-cat-new", typed => {
      const name = typed.trim() ? cleanMemoryCategory(typed) : "";
      if (!name) return renderSettings();
      if (!memoryOf(name)) store.memory.items.push({ id: memoryId(), category: name, text: "", updatedAt: now() });
      openMemoryCategory(name, !memoryOf(name)?.text);
    });
  });
  $("#dropMemoryCat")?.addEventListener("click", async () => {
    if (!item) return;
    if (
      !(await askConfirm({
        title: t`删去「${item.category}」这一类？`,
        body: t("这一类的记忆将被移除，无法撤销；对话不受影响。"),
        ok: t("删去")
      }))
    )
      return;
    store.memory.items = store.memory.items.filter(entry => entry !== item);
    saveStore();
    openMemoryCategory(null);
  });
  $("#clearMemory")?.addEventListener("click", async () => {
    if (
      !(await askConfirm({
        title: t("清空记忆？"),
        body: t`${store.memory.items.length} 类记忆将被移除，无法撤销；对话不受影响。`,
        ok: t("清空")
      }))
    )
      return;
    store.memory.items = [];
    saveStore();
    renderSettings();
    toast(t("记忆已清空"));
  });
}
