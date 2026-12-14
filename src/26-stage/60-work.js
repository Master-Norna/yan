// 言 · 工作区：独立目录树、页签与内容区。复用桥接、文件图及预览能力，不借卷宗的页面。
const work = {
  // true 时舞台显示工作区，false 时显示浏览器；并非两个同时展开的区域。
  open: false,
  /** @type {string} 绑的目录，也是此刻站着的那一层（绝对路径，正斜杠） */
  root: "",
  // 换根会重建工作区，即使稍后回到同一路径，那也不是发请求时的那一份。
  rootRev: 0,
  /** @type {{id:string, root:string}|null} 当前对话与它（或待绑）目录的「同一处」判据（见 workPathKey）；同一段里走层不重置，同一目录换对话也不重置 */
  context: null,
  /** @type {"list"|"changes"|"search"} */
  mode: "list",
  /** @type {Set<string>} */
  expanded: new Set(),
  /** @type {Map<string, any>} */
  branches: new Map(),
  /** @type {{path:string,diff:boolean,raw:boolean,pinned:boolean}[]} */
  tabs: [],
  active: -1,
  collapsed: false,
  search: "",
  /** @type {WorkRow[]} */
  searchRows: [],
  searchStatus: "",
  /** @type {AbortController|null} */
  searchController: null,
  terminal: false,
  terminalText: "",
  terminalDir: "",
  terminalWide: false,
  /** @type {string[]} */
  terminalHistory: [],
  terminalHistoryAt: 0,
  terminalDraft: "",
  /** @type {{controller:AbortController, job:{id:string,key:string}|null, stopping:boolean}|null} */
  command: null,
  /** @type {{ path: string, name: string, size: number, modifiedAt: string }[]} 这一层的件，路径相对根 */
  entries: [],
  /** @type {{ path: string, name: string, files?: number, folders?: number, modifiedAt?: string }[]} 夹，同上 */
  dirs: [],
  /** 当前目录或改动路径已查完 */
  full: false,
  /** @type {Map<string, { kind: string, size?: number, modifiedAt?: string } | null>} */
  changeEntries: new Map(),
  /** @type {{ path: string, created: boolean }[]} 与 changeEntries 是同一趟取的快照 */
  changeFiles: [],
  /** @type {string|null} 改动面所属答复 */
  changeReply: null,
  truncated: false,
  error: "",
  /** @type {{ dir: string, kind: "file"|"dir" }|null} */
  creating: null,
  /** @type {string} */
  renaming: "",
  renameSaving: false,
  // 每一趟「新建 / 改名」各领一个号：回执回来只清自己那一趟的标记。
  // 不认号的话，先前那一趟迟到的回执会把后来这一趟刚立起的标记抹掉（见 workDropInlineTicket）
  inlineTicket: 0,
  searchDir: "",
  /** 画着的是哪一副样子（""/list/empty）：壳子只在换样子时重画 */
  rev: 0
};

// 编辑稿留在本页内存，切换页签、浏览器、对话不会抹去未保存的字。
/** @type {Map<string, {scope:{workdir:string,path:string,roam:boolean}, base:string, text:string, sig:string, saving:boolean, sent?:string, office?:{parts:Record<string,string>, extension:string, original:string, preview:Awaited<ReturnType<typeof officeInlinePreview>>, position?:ReturnType<typeof workCapturePosition>}}>} */
const workDrafts = new Map();
/** @type {Map<string, ReturnType<typeof workCapturePosition>>} */
const workPositions = new Map();
/** @type {Set<string>} */
const workTextFiles = new Set();
function workDirty(path) {
  const draft = workDrafts.get(path);
  // 保存中另有一份已交出去的快照：回执未到之前，即便输入又改回旧文（与 base 相同），盘上也可能已写成提交的那份，
  // 这一答还没结清，离页仍需拦（见 workSaveEditor）。
  return !!draft && (draft.base !== draft.text || (draft.saving && draft.sent !== undefined && draft.sent !== draft.text));
}
function workCanEdit(tab) {
  if (!tab || tab.diff) return false;
  return (
    fileKind(tab.path).group === "text" ||
    workTextFiles.has(tab.path) ||
    ["docx", "xlsx", "odt", "ods", "ipynb"].includes(fileExtension(tab.path))
  );
}
function workSyncViewerText(path, stage) {
  if (stage?.querySelector(".file-viewer-code")) workTextFiles.add(path);
  else workTextFiles.delete(path);
  workPaintTabs();
}
function workSyncTextareaHeight(input) {
  if (CSS.supports?.("field-sizing", "content")) return;
  input.style.height = "auto";
  input.style.height = input.scrollHeight + "px";
}
function workBindTextArea(input, onChange, { indent = true } = {}) {
  workSyncTextareaHeight(input);
  input.addEventListener("input", () => {
    workSyncTextareaHeight(input);
    onChange(input.value);
  });
  if (!indent) return;
  input.addEventListener("keydown", event => {
    if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    event.preventDefault();
    const start = input.selectionStart ?? 0,
      end = input.selectionEnd ?? 0,
      value = input.value;
    if (!event.shiftKey && start === end) {
      if (!document.execCommand?.("insertText", false, "  ")) input.setRangeText("  ", start, end, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }
    const lineStart = value.lastIndexOf("\n", Math.max(0, start - 1)) + 1,
      lineEndIndex = value.indexOf("\n", end > start && value[end - 1] === "\n" ? end - 1 : end),
      lineEnd = lineEndIndex < 0 ? value.length : lineEndIndex,
      lines = value.slice(lineStart, lineEnd).split("\n");
    let firstDelta = 0,
      totalDelta = 0;
    const next = lines
      .map((line, i) => {
        if (!event.shiftKey) {
          if (i === 0) firstDelta = 2;
          totalDelta += 2;
          return "  " + line;
        }
        const cut = line.startsWith("\t") ? 1 : line.startsWith("  ") ? 2 : line.startsWith(" ") ? 1 : 0;
        if (i === 0) firstDelta = -cut;
        totalDelta -= cut;
        return line.slice(cut);
      })
      .join("\n");
    input.setRangeText(next, lineStart, lineEnd, "preserve");
    input.setSelectionRange(Math.max(lineStart, start + firstDelta), Math.max(lineStart, end + totalDelta));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function workMoveCellCaret(target) {
  target.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(target);
  range.collapse(false);
  const sel = document.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}
// 可编辑格里的纯文本：浏览器把换行画成 <div>、<br> 这类块，textContent 会把它们连成一串，
// 粘贴两行再保存就成了「第一行第二行」。按块与 <br> 还原成 \n，读写与序列化才和画面上看到的一致。
// 末尾不能无条件裁：格里的数据本身就可能以换行结尾（CSV 里 "hello\n"），一裁就静默丢字；
// 但粘完多行后浏览器常在末尾补一个空块，那一个是可编辑占位，不是用户多敲的一行。
function workCellText(el) {
  const lines = [];
  let current = "",
    tailEmptyBlock = false;
  const isBlock = node => node.nodeType === 1 && ["div", "p", "li"].includes(node.nodeName.toLowerCase());
  const inlineText = node => {
    if (node.nodeType === 3) return node.nodeValue;
    if (node.nodeType !== 1) return "";
    if (node.nodeName.toLowerCase() === "br") return "\n";
    let text = "";
    for (const child of node.childNodes) text += inlineText(child);
    return text;
  };
  const blockText = node => {
    const children = [...node.childNodes];
    // 空块里孤零零的 <br> 只是占位，不是一行内容
    if (children.length === 1 && children[0].nodeName?.toLowerCase() === "br") return "";
    let text = "";
    for (const child of children) text += inlineText(child);
    return text;
  };
  for (const node of el.childNodes) {
    if (isBlock(node)) {
      if (current) {
        lines.push(current);
        current = "";
      }
      const text = blockText(node);
      lines.push(text);
      tailEmptyBlock = !text;
    } else {
      current += inlineText(node);
      tailEmptyBlock = false;
    }
  }
  if (current) lines.push(current);
  // 末尾空块是浏览器补的可编辑占位，不是数据行；数据里的末尾换行在文本节点里（"\n"），不受影响
  if (tailEmptyBlock && lines.length > 1) lines.pop();
  const text = lines.join("\n");
  // 只剩换行的：那是空格的占位（数据里的空行会作为文本节点的换行留下）
  return text.replace(/\n/g, "") ? text : "";
}
function workBindTableGrid(table, { selector = "", allowNewline = false } = {}) {
  table.addEventListener("mousedown", event => {
    if (event.button !== 0) return;
    const cell = /** @type {HTMLElement|null} */ (/** @type {Element} */ (event.target).closest("td, th"));
    if (!cell) return;
    const target = cell.matches(selector) ? cell : /** @type {HTMLElement|null} */ (cell.querySelector(selector));
    if (target && document.activeElement !== target && event.target === cell && target !== cell) {
      event.preventDefault();
      target.focus({ preventScroll: true });
    }
  });
  table.addEventListener("keydown", event => {
    const cell = /** @type {HTMLElement|null} */ (/** @type {Element} */ (event.target).closest(selector));
    if (!cell || event.isComposing) return;
    if (event.key === "Tab") {
      const cells = [...table.querySelectorAll(selector)],
        at = cells.indexOf(cell),
        next = cells[at + (event.shiftKey ? -1 : 1)];
      if (!next) return;
      event.preventDefault();
      workMoveCellCaret(next);
      return;
    }
    if (event.key === "Enter") {
      if (allowNewline && (event.altKey || event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      const tr = cell.closest("tr"),
        rows = [...table.querySelectorAll("tr")],
        col = [...(tr?.children || [])].indexOf(/** @type {Element} */ (cell.closest("td, th"))),
        step = event.shiftKey ? -1 : 1;
      for (let r = rows.indexOf(tr) + step; r >= 0 && r < rows.length; r += step) {
        const td = rows[r]?.children[col];
        const next = td?.matches(selector) ? td : td?.querySelector(selector);
        if (next) {
          workMoveCellCaret(next);
          break;
        }
      }
      return;
    }
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      if (workCellText(cell).includes("\n")) return;
      const tr = cell.closest("tr"),
        rows = [...table.querySelectorAll("tr")],
        col = [...(tr?.children || [])].indexOf(/** @type {Element} */ (cell.closest("td, th"))),
        step = event.key === "ArrowUp" ? -1 : 1;
      for (let r = rows.indexOf(tr) + step; r >= 0 && r < rows.length; r += step) {
        const td = rows[r]?.children[col];
        const next = td?.matches(selector) ? td : td?.querySelector(selector);
        if (next) {
          event.preventDefault();
          workMoveCellCaret(next);
          break;
        }
      }
    }
  });
}
function workShowEditorFrame(tab, html, trigger, note = "") {
  showInFileViewer(tab.path.split("/").pop(), html, trigger, t("览"), "stage");
  // 预览落在这一份上之后才画工具条：「览 / 源」与编辑那几枚按「所看的是不是这一页签」来定，
  // 提前画（预览还没换过去时）会把这件当成借看别处，只剩一枚「编辑」（12-07 踩到）
  viewerSource = { file: tab.path };
  workPaintTabs();
  $("#fileViewerOpen").classList.remove("hidden");
  $("#fileViewerNote").textContent = note;
  const stage = $("#fileViewerStage");
  if (note && stage) {
    const moved = stage.querySelector(".file-viewer-note");
    if (moved) moved.classList.add("moved");
  }
  return stage;
}
function workRenderTextEditor(tab, draft, trigger = null, note = "") {
  const stage = workShowEditorFrame(
    tab,
    `<div class="file-viewer-text"><textarea class="work-file-editor" spellcheck="false" aria-label="${escapeHtml(t("编辑"))}"></textarea></div>`,
    trigger,
    note
  );
  const paper = /** @type {HTMLElement} */ (stage.querySelector(".file-viewer-text")),
    input = /** @type {HTMLTextAreaElement} */ (paper.querySelector(".work-file-editor"));
  input.value = draft.text;
  workBindTextArea(
    input,
    value => {
      draft.text = value;
      workPaintTabs();
    },
    { indent: true }
  );
  paper.addEventListener("mousedown", event => {
    if (event.target !== paper || event.button !== 0) return;
    event.preventDefault();
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  });
  workRestorePosition(workPositions.get(tab.path));
}
function workRenderTableEditor(tab, draft, trigger = null) {
  const split = fileExtension(tab.path) === "tsv" ? "\t" : ",",
    // 记录跨度取自打开时的原文：之后正文改短改长，再拿旧跨度切新正文就全错位了
    source = draft.text,
    parsed = scanDelimited(source, split),
    rawRows = parsed.rows.length ? parsed.rows : [[""]],
    cols = Math.max(1, ...rawRows.map(row => row.length));
  if (rawRows.length > 800 || cols > 50 || rawRows.length * cols > 10000) {
    return workRenderTextEditor(tab, draft, trigger, t("表格过大，已切换源码编辑"));
  }
  const rows = rawRows.map(row => Array.from({ length: cols }, (_, i) => row[i] ?? "")),
    originals = parsed.rows.map((row, r) => ({
      index: r,
      raw: parsed.spans[r] ? draft.text.slice(parsed.spans[r][0], parsed.spans[r][1]) : "",
      // 原行本来有几列：画面把每行补齐到等宽，但补齐只是显示的事，写回时不能凭空长出尾部的空列
      width: row.length,
      key: JSON.stringify(row)
    }));
  let colCount = cols,
    activeRow = 0,
    activeCol = 0;
  const syncText = (force = false) => {
    if (!force && !parsed.rows.length && rows.length === 1 && colCount === 1 && !rows[0][0]) {
      draft.text = "";
      return workPaintTabs();
    }
    const entries = rows.map((row, r) => {
      const orig = originals[r];
      // 新添的行照当前表格宽度写满；本来就在文件里的行，末尾新补出来的空格不算数据，丢掉。
      // 但至少留到原行本来有的列：原行末列是空的（如 "a,b,"）也得保住，那一列在原文里是有的
      if (!orig) return { index: -1, text: serializeDelimitedRow(row, split) };
      let end = row.length;
      while (end > orig.width && row[end - 1] === "") end--;
      const cells = end === row.length ? row : row.slice(0, end);
      return {
        index: orig.index,
        text: orig.key === JSON.stringify(cells) ? orig.raw : serializeDelimitedRow(cells, split)
      };
    });
    // 逐条接回原文而不是 join("\n")：记录之间的物理空行、记录内的换行与原换行风格都留着
    draft.text = rebuildDelimited(source, parsed.spans, entries, parsed.trailingNewline);
    workPaintTabs();
  };
  const render = (focusAt = null) => {
    const position = workCapturePosition(),
      head = rows[0]
        .map(
          (cell, c) =>
            `<th><div class="work-table-cell" contenteditable="plaintext-only" spellcheck="false" role="textbox" aria-label="${escapeHtml(t("编辑"))}" data-row="0" data-col="${c}">${escapeHtml(cell)}</div></th>`
        )
        .join(""),
      body = rows
        .slice(1)
        .map(
          (row, i) =>
            `<tr>${row
              .map(
                (cell, c) =>
                  `<td><div class="work-table-cell" contenteditable="plaintext-only" spellcheck="false" role="textbox" aria-label="${escapeHtml(t("编辑"))}" data-row="${i + 1}" data-col="${c}">${escapeHtml(cell)}</div></td>`
              )
              .join("")}</tr>`
        )
        .join("");
    const stage = workShowEditorFrame(
      tab,
      `<div class="file-viewer-text file-viewer-fit"><table class="file-viewer-table work-table-editor"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table><div class="work-table-actions"><button type="button" data-table-action="add-row">+ ${t("添行")}</button><button type="button" data-table-action="add-col">+ ${t("添列")}</button><button type="button" data-table-action="del-row"${rows.length <= 1 ? " disabled" : ""}>${t("删行")}</button><button type="button" data-table-action="del-col"${colCount <= 1 ? " disabled" : ""}>${t("删列")}</button></div></div>`,
      trigger
    );
    const table = /** @type {HTMLTableElement} */ (stage.querySelector(".work-table-editor"));
    workBindTableGrid(table, { selector: ".work-table-cell", allowNewline: true });
    table.addEventListener("focusin", event => {
      const cell = /** @type {HTMLElement|null} */ (/** @type {Element} */ (event.target).closest(".work-table-cell"));
      if (!cell) return;
      activeRow = Number(cell.dataset.row);
      activeCol = Number(cell.dataset.col);
    });
    table.addEventListener("paste", event => {
      const cell = /** @type {HTMLElement|null} */ (/** @type {Element} */ (event.target).closest(".work-table-cell"));
      if (!cell) return;
      event.preventDefault();
      const plain = /** @type {ClipboardEvent} */ (event).clipboardData?.getData("text/plain")?.replace(/\r\n/g, "\n") || "";
      if (plain && !document.execCommand?.("insertText", false, plain)) cell.textContent += plain;
    });
    table.addEventListener("input", event => {
      const cell = /** @type {HTMLElement|null} */ (/** @type {Element} */ (event.target).closest(".work-table-cell"));
      if (!cell) return;
      const r = Number(cell.dataset.row),
        c = Number(cell.dataset.col),
        val = workCellText(cell);
      if (rows[r]) rows[r][c] = val;
      syncText(true);
    });
    stage.querySelector(".work-table-actions")?.addEventListener("click", event => {
      const btn = /** @type {HTMLElement|null} */ (/** @type {Element} */ (event.target).closest("[data-table-action]"));
      if (!btn) return;
      const action = btn.dataset.tableAction;
      if (action === "add-row") {
        rows.push(Array(colCount).fill(""));
        originals.push(null);
        syncText(true);
        return render({ r: rows.length - 1, c: Math.min(activeCol, colCount - 1) });
      }
      if (action === "add-col") {
        colCount += 1;
        for (const row of rows) row.push("");
        // 列变了，每行都要重新序列化；但仍按原记录定位，记录之间的空行不吃掉
        originals.forEach((orig, r) => {
          if (!orig) return;
          orig.width = rows[r].length;
          orig.key = null;
        });
        syncText(true);
        return render({ r: Math.min(activeRow, rows.length - 1), c: colCount - 1 });
      }
      if (action === "del-row" && rows.length > 1) {
        const at = Math.min(activeRow, rows.length - 1);
        rows.splice(at, 1);
        originals.splice(at, 1);
        syncText(true);
        return render({ r: Math.min(at, rows.length - 1), c: Math.min(activeCol, colCount - 1) });
      }
      if (action === "del-col" && colCount > 1) {
        const at = Math.min(activeCol, colCount - 1);
        colCount -= 1;
        for (const row of rows) row.splice(at, 1);
        originals.forEach((orig, r) => {
          if (!orig) return;
          orig.width = rows[r].length;
          orig.key = null;
        });
        syncText(true);
        return render({ r: Math.min(activeRow, rows.length - 1), c: Math.min(at, colCount - 1) });
      }
    });
    workRestorePosition(focusAt ? position : workPositions.get(tab.path));
    if (focusAt) {
      const target = /** @type {HTMLElement|null} */ (
        table.querySelector(`.work-table-cell[data-row="${focusAt.r}"][data-col="${focusAt.c}"]`)
      );
      if (target) workMoveCellCaret(target);
    }
  };
  render();
}
function workRenderMarkdownInlineHtml(text) {
  if (!window.marked || !window.DOMPurify) return escapeHtml(text);
  try {
    return DOMPurify.sanitize(marked.parseInline(String(text || "")), PURIFY_OPTIONS);
  } catch {
    return escapeHtml(text);
  }
}
function workRenderMarkdownBlockHtml(tok, raw, hasLinks) {
  if (tok.type === "def") return `<div class="work-md-def">${escapeHtml(raw)}</div>`;
  if (!hasLinks || !window.marked || !window.DOMPurify) return renderMarkdown(raw);
  try {
    return DOMPurify.sanitize(marked.parser([tok]), PURIFY_OPTIONS);
  } catch {
    return renderMarkdown(raw);
  }
}
// 一格原文的竖线是不是转义出来的（前面连着奇数个反斜杠）
function tableRowEscaped(line, at) {
  let count = 0;
  for (let i = at - 1; i >= 0 && line[i] === "\\"; i--) count++;
  return count % 2 === 1;
}
// GFM 表格行里每一格在原文中的区间：掐掉首尾的竖线与两侧空白。
// 写回时只换改到的那一格——渲染只显示表头那么多列，原文里多出来的格不能被顺手丢掉。
function tableRowCells(line) {
  const cells = [];
  const span = (from, to) => {
    let start = from,
      end = to;
    while (start < end && (line[start] === " " || line[start] === "\t")) start++;
    while (end > start && (line[end - 1] === " " || line[end - 1] === "\t")) end--;
    return { start, end, text: line.slice(start, end) };
  };
  let from = 0;
  while (from < line.length && (line[from] === " " || line[from] === "\t")) from++;
  if (line[from] === "|") from++;
  let to = line.length;
  while (to > from && (line[to - 1] === " " || line[to - 1] === "\t")) to--;
  if (to > from && line[to - 1] === "|" && !tableRowEscaped(line, to - 1)) to--;
  let start = from;
  for (let i = from; i < to; i++) {
    if (line[i] !== "|" || tableRowEscaped(line, i)) continue;
    cells.push(span(start, i));
    start = i + 1;
  }
  cells.push(span(start, to));
  return cells;
}
// 一格文字写回原文：竖线一律转义；前面已经连着反斜杠的照数补齐成偶数，不然读回来会被当成转义、吃掉这一格；
// 末尾落单的反斜杠同样成对写，免得它把这一格后面的竖线一起吃掉
function tableCellText(value) {
  const text = String(value ?? "");
  let out = "";
  for (const ch of text) {
    if (ch !== "|") {
      out += ch;
      continue;
    }
    let back = 0;
    while (out.endsWith("\\")) {
      out = out.slice(0, -1);
      back++;
    }
    out += "\\".repeat(back + (back % 2)) + "\\|";
  }
  let tail = 0;
  while (out.endsWith("\\")) {
    out = out.slice(0, -1);
    tail++;
  }
  return out + "\\".repeat(tail + (tail % 2)) || " ";
}
// 把一格的新文字放回这一行：原有的格只换这一格，别格原样；原文没有这一格（渲染时补齐出来的空格子）就在行尾补齐，
// 中间缺几格补几格——只补一格会把这一格挤到前面几列去
function replaceTableCell(line, cells, c, value) {
  const text = tableCellText(value);
  const cell = cells[c];
  if (cell) {
    const next = line.slice(0, cell.start) + text + line.slice(cell.end);
    return { line: next, cells: tableRowCells(next) };
  }
  const body = line.replace(/\s*$/, ""),
    tail = body.endsWith("|") && !tableRowEscaped(body, body.length - 1),
    pads = " |".repeat(Math.max(0, c - cells.length)),
    next = tail ? `${body}${pads} ${text} |` : `${body}${pads} | ${text}`;
  return { line: next, cells: tableRowCells(next) };
}
// 改 Markdown 表格里的一格，返回整块的新原文：只替换那一格（含需要时补出的一格），别的行、别格一字不动。
// 对不上原文（那一行不在块里）返回 null，调用处不写回。
function editMarkdownTableCell(text, r, c, value) {
  const lines = text.split("\n"),
    at = r === 0 ? 0 : r + 1;
  if (lines[at] === undefined) return null;
  return lines.map((line, i) => (i === at ? replaceTableCell(line, tableRowCells(line), c, value).line : line)).join("\n");
}
function workRenderMarkdownEditor(tab, draft, trigger = null) {
  if (!window.marked) return workRenderTextEditor(tab, draft, trigger);
  const tokens = marked.lexer(draft.text);
  if (tokens.length > 400) return workRenderTextEditor(tab, draft, trigger, t("内容较多，已切换源码编辑"));
  const hasLinks = !!Object.keys(tokens.links || {}).length,
    blocks = [];
  // 每个块的源码区间要在原文里找出来，不能拿各块 raw 的长度一路累加：lexer 会丢掉重复的链接定义（[a]: … 只留第一条），
  // 被丢的那行仍占着原文，累加出来的位置就整体前移，编辑后面的块会切到定义行、写回时把没动过的原文写坏。
  // 按 raw 在原文中从上一次的位置往后找，找不到可信区间就退回「源」，不拿渲染 token 猜坐标。
  let offset = 0;
  for (const tok of tokens) {
    const at = draft.text.indexOf(tok.raw, offset);
    if (at < 0) return workRenderTextEditor(tab, draft, trigger, t("未能对齐原文，已切换源码编辑"));
    offset = at + tok.raw.length;
    if (tok.type === "space") continue;
    const raw = tok.raw.replace(/\n+$/, ""),
      start = at;
    blocks.push({ start, end: start + raw.length, raw, tok });
  }
  const html = `<div class="file-viewer-text markdown work-md-editor">${blocks
    .map(
      (b, i) =>
        `<div class="work-md-block" data-md-block="${i}" data-md-start="${b.start}" data-md-end="${b.end}" data-md-type="${escapeHtml(b.tok.type)}" tabindex="-1">${workRenderMarkdownBlockHtml(b.tok, b.raw, hasLinks)}</div>`
    )
    .join("")}<button type="button" class="work-md-append" data-md-append>${t("继续写作…")}</button></div>`;
  const stage = workShowEditorFrame(tab, html, trigger),
    root = /** @type {HTMLElement} */ (stage.querySelector(".work-md-editor"));
  renderEnhancements(root);
  const shiftAfter = (el, delta) => {
    if (!delta) return;
    let passed = false;
    for (const node of root.querySelectorAll(".work-md-block")) {
      const b = /** @type {HTMLElement} */ (node);
      if (b === el) {
        b.dataset.mdEnd = String(Number(b.dataset.mdEnd) + delta);
        passed = true;
        continue;
      }
      if (!passed) continue;
      b.dataset.mdStart = String(Number(b.dataset.mdStart) + delta);
      b.dataset.mdEnd = String(Number(b.dataset.mdEnd) + delta);
    }
  };
  const bindMdTable = (block, tok) => {
    const table = block.querySelector("table");
    if (!table || tok.type !== "table") return;
    const matrix = [tok.header.map(c => c.text), ...tok.rows.map(r => r.map(c => c.text))],
      rows = [...table.querySelectorAll("tr")];
    rows.forEach((tr, r) => {
      [...tr.children].forEach((cellEl, c) => {
        const cell = /** @type {HTMLElement} */ (cellEl);
        if (!cell.matches("th, td") || !matrix[r]) return;
        cell.contentEditable = "plaintext-only";
        cell.spellcheck = false;
        cell.classList.add("work-md-cell");
        cell.setAttribute("role", "textbox");
        cell.setAttribute("aria-label", t("编辑"));
        cell.addEventListener("focus", () => {
          const raw = matrix[r][c] ?? "";
          if (cell.textContent === raw && !cell.querySelector("*")) return;
          cell.textContent = raw;
          document.getSelection()?.collapse(cell.firstChild || cell, raw.length);
        });
        cell.addEventListener("mousedown", event => {
          if (event.button !== 0 || document.activeElement === cell) return;
          const raw = matrix[r][c] ?? "";
          if (cell.textContent === raw && !cell.querySelector("*")) return;
          event.preventDefault();
          cell.focus({ preventScroll: true });
        });
        cell.addEventListener("beforeinput", event => {
          const input = /** @type {InputEvent} */ (event);
          if (["insertParagraph", "insertLineBreak", "insertFromDrop"].includes(input.inputType)) input.preventDefault();
        });
        cell.addEventListener("paste", event => {
          event.preventDefault();
          const value = /** @type {ClipboardEvent} */ (event).clipboardData?.getData("text/plain").replace(/[\u0000-\u001f]/g, " ");
          if (value && !document.execCommand?.("insertText", false, value)) cell.textContent += value;
        });
        cell.addEventListener("input", () => {
          const val = cell.textContent.replace(/[\u0000-\u001f]/g, " ");
          if (val !== cell.textContent) cell.textContent = val;
          const s = Number(block.dataset.mdStart),
            e = Number(block.dataset.mdEnd),
            // 只换这一格：整表从显示矩阵重建会把表头之外多出来的格、别格的行内格式一并抹掉
            nextRaw = editMarkdownTableCell(draft.text.slice(s, e), r, c, val);
          if (nextRaw == null) return;
          matrix[r][c] = val;
          draft.text = draft.text.slice(0, s) + nextRaw + draft.text.slice(e);
          shiftAfter(block, nextRaw.length - (e - s));
          workPaintTabs();
        });
        cell.addEventListener("blur", () => {
          cell.innerHTML = workRenderMarkdownInlineHtml(matrix[r][c] ?? "");
        });
      });
    });
    workBindTableGrid(table, { selector: ".work-md-cell" });
  };
  const mdBlocks = root.querySelectorAll(".work-md-block");
  blocks.forEach((b, i) => {
    if (b.tok.type === "table") bindMdTable(mdBlocks[i], b.tok);
  });
  const openBlock = (block, { initialValue = /** @type {string|undefined} */ (undefined), appendMode = false } = {}) => {
    if (!block || block.querySelector(".work-md-inline")) return;
    const start = Number(block.dataset.mdStart),
      end = Number(block.dataset.mdEnd),
      raw = initialValue ?? draft.text.slice(start, end);
    let prefix = "";
    block.classList.add("editing");
    block.innerHTML = `<textarea class="work-md-inline" spellcheck="false" aria-label="${escapeHtml(t("编辑"))}"></textarea>`;
    const textarea = /** @type {HTMLTextAreaElement} */ (block.querySelector(".work-md-inline"));
    textarea.value = raw;
    workBindTextArea(
      textarea,
      value => {
        if (appendMode && !prefix && value) {
          const before = draft.text.slice(0, Number(block.dataset.mdStart));
          prefix = before ? (before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n") : "";
          if (prefix) {
            draft.text = before + prefix + draft.text.slice(Number(block.dataset.mdStart));
            block.dataset.mdStart = String(Number(block.dataset.mdStart) + prefix.length);
            block.dataset.mdEnd = String(Number(block.dataset.mdEnd) + prefix.length);
          }
        }
        const s = Number(block.dataset.mdStart),
          e = Number(block.dataset.mdEnd);
        draft.text = draft.text.slice(0, s) + value + draft.text.slice(e);
        shiftAfter(block, value.length - (e - s));
        workPaintTabs();
      },
      { indent: true }
    );
    textarea.addEventListener("blur", () => {
      const s = Number(block.dataset.mdStart),
        e = Number(block.dataset.mdEnd),
        val = draft.text.slice(s, e);
      block.classList.remove("editing");
      if (!val.trim()) {
        if (appendMode) return block.remove();
        setTimeout(() => {
          if (root.isConnected && !root.querySelector(".work-md-inline, .work-md-cell:focus")) {
            workRememberPosition();
            workRenderMarkdownEditor(tab, draft, trigger);
          }
        }, 0);
        return;
      }
      const sub = marked.lexer(val).filter(item => item.type !== "space");
      if (sub.length === 1 && sub[0].type !== "table" && !hasLinks) {
        block.dataset.mdType = sub[0].type;
        block.innerHTML = workRenderMarkdownBlockHtml(sub[0], val, false);
        renderEnhancements(block);
      } else {
        setTimeout(() => {
          if (root.isConnected && !root.querySelector(".work-md-inline, .work-md-cell:focus")) {
            workRememberPosition();
            workRenderMarkdownEditor(tab, draft, trigger);
          }
        }, 0);
      }
    });
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  };
  root.addEventListener("click", event => {
    const target = /** @type {Element} */ (event.target);
    if (target.closest("[data-copy-code], .work-md-cell, .work-md-inline")) return;
    if (target.closest("[data-md-append]")) {
      const block = document.createElement("div");
      block.className = "work-md-block";
      block.dataset.mdStart = String(draft.text.length);
      block.dataset.mdEnd = String(draft.text.length);
      block.tabIndex = -1;
      root.querySelector("[data-md-append]")?.before(block);
      return openBlock(block, { initialValue: "", appendMode: true });
    }
    const block = /** @type {HTMLElement|null} */ (target.closest(".work-md-block"));
    if (!block || block.dataset.mdType === "table") return;
    if (target.closest("a")) event.preventDefault();
    openBlock(block);
  });
  if (!blocks.length) {
    const block = document.createElement("div");
    block.className = "work-md-block";
    block.dataset.mdStart = "0";
    block.dataset.mdEnd = "0";
    block.tabIndex = -1;
    root.querySelector("[data-md-append]")?.before(block);
    openBlock(block, { initialValue: "", appendMode: true });
  }
  workRestorePosition(workPositions.get(tab.path));
}
// 一段 JSON 里的数字能不能原样转成 JS 数：大整数、长小数一转就变，整份 parse 再 stringify 会把没动过的值也改写。
// 只扫字符串之外的数字；写成 1.0、1e3 这类转不回原样的也算「不能」
function jsonNumbersExact(text) {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      for (i += 1; i < text.length; i++) {
        if (text[i] === "\\") i += 1;
        else if (text[i] === '"') break;
      }
      continue;
    }
    if (ch !== "-" && !(ch >= "0" && ch <= "9")) continue;
    let end = i + 1;
    while (end < text.length && /[0-9eE+.\-]/.test(text[end])) end++;
    const raw = text.slice(i, end);
    if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)) continue;
    i = end - 1;
    if (/^-?\d+$/.test(raw)) {
      // -0 一转就成了 0：JSON 里存不住它的符号，整份 parse 再 stringify 会悄悄改写
      if (raw === "-0") return false;
      try {
        if (BigInt(raw) !== BigInt(Number(raw))) return false;
      } catch {
        return false;
      }
    } else if (String(Number(raw)) !== raw) return false;
  }
  return true;
}
function workRenderNotebookEditor(tab, draft, trigger = null) {
  let book;
  try {
    book = JSON.parse(draft.text);
  } catch {
    return workRenderTextEditor(tab, draft, trigger);
  }
  if (!book || typeof book !== "object" || !Array.isArray(book.cells) || book.cells.length > 200) {
    return workRenderTextEditor(tab, draft, trigger);
  }
  // 整份 parse 再 stringify 会把没动过的数字重新写一遍：大整数一转就少一截。保不了真就只给源码编辑
  if (!jsonNumbersExact(draft.text))
    return workRenderTextEditor(tab, draft, trigger, t("笔记本里有 JS 不能精确表示的数字，已切换源码编辑"));
  const indentMatch = /\n([ \t]+)"cells"/.exec(draft.text),
    indent = indentMatch ? indentMatch[1] : 1,
    trailing = /\n$/.test(draft.text) ? "\n" : "";
  const body = book.cells
    .map((cell, i) => {
      if (cell.cell_type !== "markdown" && cell.cell_type !== "code") return "";
      const code = cell.cell_type === "code",
        outputs = code ? ipynbOutputs(cell.outputs) : "";
      return `<div class="work-ipynb-block" data-ipynb-cell="${i}"><div class="work-ipynb-head"><span>${code ? t("代码") : "Markdown"}${cell.execution_count != null ? ` [${cell.execution_count}]` : ""}</span></div><textarea class="work-ipynb-cell${code ? " code" : ""}" spellcheck="false" aria-label="${escapeHtml(t("编辑"))}"></textarea>${outputs ? `<div class="work-ipynb-out">${renderMarkdown(outputs)}</div>` : ""}</div>`;
    })
    .join("");
  const stage = workShowEditorFrame(
    tab,
    `<div class="file-viewer-text markdown work-ipynb-editor">${body || `<p class="file-viewer-note">${escapeHtml(t("空文件"))}</p>`}</div>`,
    trigger
  );
  renderEnhancements(stage);
  for (const block of stage.querySelectorAll("[data-ipynb-cell]")) {
    const i = Number(/** @type {HTMLElement} */ (block).dataset.ipynbCell),
      cell = book.cells[i],
      wasArray = Array.isArray(cell.source),
      textarea = /** @type {HTMLTextAreaElement} */ (block.querySelector(".work-ipynb-cell"));
    textarea.value = wasArray ? cell.source.join("") : String(cell.source || "");
    workBindTextArea(
      textarea,
      value => {
        cell.source = wasArray ? (value ? value.match(/[^\n]*\n|[^\n]+$/g) || [] : []) : value;
        draft.text = JSON.stringify(book, null, indent) + trailing;
        workPaintTabs();
      },
      { indent: cell.cell_type === "code" }
    );
  }
  workRestorePosition(workPositions.get(tab.path));
}
function workRenderEditor(tab, trigger = null) {
  const draft = workDrafts.get(tab.path);
  if (!draft) return;
  if (draft.office) {
    const values = JSON.parse(draft.text),
      original = JSON.parse(draft.office.original),
      preview = draft.office.preview,
      position = workPositions.get(tab.path) || draft.office.position;
    showInFileViewer(tab.path.split("/").pop(), preview.html, trigger, t("览"), "stage");
    viewerSource = { file: tab.path };
    $("#fileViewerOpen").classList.remove("hidden");
    const stage = $("#fileViewerStage"),
      note = stage.querySelector(".file-viewer-note");
    if (note) {
      $("#fileViewerNote").textContent = note.getAttribute("data-head") || "";
      note.classList.add("moved");
    }
    for (const field of stage.querySelectorAll("[data-office-field]")) {
      const el = /** @type {HTMLElement} */ (field),
        group = preview.groups[Number(el.dataset.officeField)],
        raw = () => group.indices.map(i => values[i]).join(""),
        initial = group.indices.map(i => original[i]).join(""),
        display = () => (raw() === initial ? group.shown : group.format ? group.format(raw()) : raw());
      el.contentEditable = "plaintext-only";
      el.spellcheck = false;
      el.setAttribute("role", "textbox");
      el.setAttribute("aria-label", t("编辑"));
      el.textContent = display();
      // 单元格日期、百分比等在未聚焦时仍照格式显示，聚焦才露出原值。
      el.addEventListener("focus", () => {
        const text = raw();
        if (el.textContent === text) return;
        el.textContent = text;
        // 换掉原文本节点会把选区留在编辑格外；把插入点放回原值末尾。
        document.getSelection()?.collapse(el.firstChild || el, text.length);
      });
      el.addEventListener("mousedown", event => {
        // 首次点格式值时由 focus 安放光标，不让浏览器再按旧文字的落点改写选区。
        if (event.button !== 0 || document.activeElement === el || el.textContent === raw()) return;
        event.preventDefault();
        el.focus({ preventScroll: true });
      });
      el.addEventListener("blur", () => {
        if (el.textContent !== display()) el.textContent = display();
      });
      el.addEventListener("beforeinput", event => {
        const input = /** @type {InputEvent} */ (event);
        if (["insertParagraph", "insertLineBreak", "insertFromDrop"].includes(input.inputType)) input.preventDefault();
      });
      el.addEventListener("paste", event => {
        const paste = /** @type {ClipboardEvent} */ (event);
        paste.preventDefault();
        const value = paste.clipboardData?.getData("text/plain").replace(/[\u0000-\u001f]/g, " ");
        if (value) document.execCommand("insertText", false, value);
      });
      el.addEventListener("input", () => {
        const text = el.textContent.replace(/[\u0000-\u001f]/g, " ");
        if (text !== el.textContent) el.textContent = text;
        if (text === raw()) return;
        officeInlineValues(group.indices, original, text).forEach((value, i) => (values[group.indices[i]] = value));
        draft.text = JSON.stringify(values);
        workPaintTabs();
      });
    }
    for (const sheetTable of stage.querySelectorAll(".viewer-sheet table")) {
      workBindTableGrid(/** @type {HTMLTableElement} */ (sheetTable), { selector: "[data-office-field]" });
    }
    renderEnhancements(stage);
    workRestorePosition(position);
    return;
  }
  const kind = fileKind(tab.path).view,
    ext = fileExtension(tab.path);
  if (!tab.raw) {
    if (kind === "table") return workRenderTableEditor(tab, draft, trigger);
    if (kind === "markdown") return workRenderMarkdownEditor(tab, draft, trigger);
    if (ext === "ipynb") return workRenderNotebookEditor(tab, draft, trigger);
    if (kind === "html") return void openFileViewer({ file: tab.path }, "", trigger, "stage", false, draft.text);
  }
  workRenderTextEditor(tab, draft, trigger);
}
function workCapturePosition() {
  const stage = $("#fileViewerStage");
  if (!stage) return null;
  const sheet = stage.querySelector("[data-viewer-tab].active"),
    panel = stage.querySelector(".viewer-sheet:not(.hidden)") || stage.querySelector(".file-viewer-fit");
  return { top: stage.scrollTop, left: stage.scrollLeft, sheet: sheet?.getAttribute("data-viewer-tab"), sheetLeft: panel?.scrollLeft || 0 };
}
function workRememberPosition() {
  const tab = work.tabs[work.active];
  if (!tab || tab.diff || !workViewingTarget().same) return;
  const pos = workCapturePosition();
  if (!pos) return;
  workPositions.set(tab.path, pos);
  const draft = workDrafts.get(tab.path);
  if (draft?.office && $("#fileViewerStage [data-office-field]")) draft.office.position = pos;
}
function workRestorePosition(position) {
  if (!position) return;
  const stage = $("#fileViewerStage");
  if (!stage) return;
  if (position.sheet != null) stage.querySelector(`[data-viewer-tab="${CSS.escape(position.sheet)}"]`)?.click();
  const panel = stage.querySelector(".viewer-sheet:not(.hidden)") || stage.querySelector(".file-viewer-fit");
  if (panel) panel.scrollLeft = position.sheetLeft;
  stage.scrollTop = position.top;
  stage.scrollLeft = position.left;
}
async function workToggleEditor(path = "") {
  const tab = work.tabs[work.active];
  if (!workCanEdit(tab)) return;
  // 借看的回包可能迟到：只对点它时的那一份进编辑，期间切到了别处就作罢
  if (path && workPathKey(tab.path) !== workPathKey(path)) return;
  const draft = workDrafts.get(tab.path);
  if (draft) {
    if (draft.saving) return;
    if (!(await workLeaveDraft(tab))) return;
    if (work.tabs[work.active] !== tab || workDrafts.get(tab.path) !== draft || draft.saving) return;
    workRememberPosition();
    workDrafts.delete(tab.path);
    await workActivate(work.active);
    return;
  }
  const scope = { workdir: work.root, path: tab.path, roam: false };
  try {
    const extension = fileExtension(tab.path),
      office = ["docx", "xlsx", "odt", "ods"].includes(extension);
    const data = await bridge("/api/work/read", { ...scope, editor: office ? "office" : true }, AbortSignal.timeout(8000));
    if (!work.open || work.tabs[work.active] !== tab || workDrafts.has(tab.path)) return;
    if (typeof data.sig !== "string" || !data.sig) throw Error(t("取回失败"));
    workRememberPosition();
    if (office) {
      const { fields } = officeEditorModel(data.parts, extension),
        text = JSON.stringify(fields.map(field => field.value)),
        reader = await viewerReader({ file: tab.path }),
        preview = await officeInlinePreview(reader, tab.path.split("/").pop(), data.parts, extension, fields);
      if (!work.open || work.tabs[work.active] !== tab || workDrafts.has(tab.path) || viewerHost !== "stage") return;
      const position = workPositions.get(tab.path) || workCapturePosition();
      workDrafts.set(tab.path, {
        scope,
        base: text,
        text,
        sig: data.sig,
        saving: false,
        office: { parts: data.parts, extension, original: text, preview, position }
      });
    } else {
      if (typeof data.text !== "string") throw Error(t("取回失败"));
      if (fileKind(tab.path).view === "html") tab.raw = true;
      workDrafts.set(tab.path, { scope, base: data.text, text: data.text, sig: data.sig, saving: false });
    }
    tab.pinned = true;
    workActivate(work.active);
    $("#fileViewerStage .work-file-editor")?.focus({ preventScroll: true });
  } catch (error) {
    toast(t`打开失败：${String(/** @type {any} */ (error).message || error).slice(0, 120)}`);
  }
}
// 有未存的稿要离开（退出编辑、叉掉页签）：问「存还是弃」——点别处即留下接着改。
// 存不成的（原件已被别人改过、桥接报错）就当没离开，稿仍在。
/** @param {any} tab @returns {Promise<boolean>} 可以离开吗 */
async function workLeaveDraft(tab) {
  if (!tab || !workDirty(tab.path)) return true;
  const answer = await askConfirm({
    title: t("先存下改动？"),
    body: t`「${tab.path.split("/").pop()}」有未保存的改动，弃了就没了。`,
    ok: t("保存"),
    danger: false,
    cancel: t("放弃"),
    cancelDanger: true,
    cancelValue: "discard"
  });
  if (answer === "discard") return true;
  if (answer !== true) return false;
  await workSaveEditor(tab);
  return !workDirty(tab.path);
}
// 冲突（原件在编辑期间被改过）：保存照旧不放宽覆盖，但得给出口，不然稿在手里、新版看不见、也拿不走。
// 两条路：并排对照磁盘上的新版，或把草稿复制走。两个都不是覆盖，原文件一个字节不动。
/** @param {any} tab @param {any} draft @param {{ missing?: boolean }} [data] */
async function workStaleExit(tab, draft, data = {}) {
  // 原件已经被外面删掉：这不是「被改过」。写回去会凭空造出一个人已经删掉的文件，对照两版也无从取回，
  // 所以照实说，只留走得通的那条既有出路——把草稿复制走（办公文档的草稿是一组字段值，只能留在页签上）
  if (data.missing) {
    if (draft.office) {
      toast(t("原文件已不在了，未写入；草稿还在这一页签上"));
      return;
    }
    const keep = await askConfirm({
      title: t("原文件已不在了"),
      body: t("磁盘上找不到这一份，草稿没有写出去。可以先把草稿复制走。"),
      ok: t("复制草稿"),
      cancel: t("留着草稿"),
      danger: false
    });
    if (keep === true) await copyAndSay(draft.text, { ok: t("草稿已复制"), fail: t("复制失败，草稿还在") });
    return;
  }
  if (draft.office) {
    // 办公文档的草稿是一组字段值，没法摊成两边对照的红绿；指一条能走到新版的路
    toast(t("原文件已被修改，未覆盖；草稿还在，关掉这一页签时选「放弃」再打开即载入新版"));
    return;
  }
  const answer = await askConfirm({
    title: t("原文件已被修改"),
    body: t("未覆盖磁盘上的新版。可以对照两版，也可以把草稿复制走。"),
    ok: t("对照两版"),
    cancel: t("复制草稿"),
    cancelValue: "copy",
    danger: false
  });
  if (answer === "copy") {
    // 报成「已复制」而实际没进剪贴板最坏：人正照着这句话把稿弃了。失败那句沿用这一处的说法（稿还在）
    await copyAndSay(draft.text, { ok: t("草稿已复制"), fail: t("复制失败，草稿还在") });
    return;
  }
  if (answer !== true) return;
  const from = work.tabs[work.active],
    navigation = workTabNavigation,
    revision = viewerRevision;
  // 同签内借看别件也换了画面，不一定经过 workActivate。
  const stayed = () => workTabNavigation === navigation && viewerRevision === revision && work.tabs[work.active] === from;
  let disk;
  try {
    disk = await bridge("/api/work/read", { ...draft.scope, editor: true }, AbortSignal.timeout(8000));
  } catch (error) {
    if (!stayed()) return;
    toast(t`读取磁盘版本失败：${String(/** @type {any} */ (error).message || error).slice(0, 120)}`);
    return;
  }
  if (!stayed()) return;
  if (typeof disk.text !== "string") return void toast(t("取回失败"));
  // 当前不必是这一张：在 B 页签上点 A 的保存朱点，就在 B 上走到这里。先把 A 拨到当前再摊对照——
  // 照「不是当前就丢」的校验，弹层应了「对照两版」却什么也不出来，人只能再点一次、再撞同一个坑
  const at = work.tabs.indexOf(tab);
  if (at < 0 || !work.open || workDrafts.get(tab.path) !== draft) return;
  if (work.active !== at) workActivate(at);
  const diff = splitDiffHtml(disk.text, draft.text, { limit: 2000 });
  workShowEditorFrame(
    tab,
    `<div class="file-viewer-text change-diff"><div class="work-diff-head"><span>${t("磁盘上的新版")}</span><span>${t("你的草稿")}</span></div><div class="tool-diff">${diff.html}</div><div class="work-table-actions"><button type="button" data-work-stale="edit">${t("回到编辑")}</button><button type="button" data-work-stale="load">${t("放弃草稿，载入新版")}</button></div></div>`,
    null,
    t("与磁盘上的新版对照")
  );
}
/** 对照页上那两枚：回编辑器，或弃稿载入新版。 @param {"edit"|"load"} action */
async function workStaleAction(action) {
  const tab = work.tabs[work.active],
    draft = tab && workDrafts.get(tab.path);
  if (!tab || !draft || draft.office) return;
  if (action === "edit") return workRenderEditor(tab);
  const answer = await askConfirm({
    title: t("放弃草稿，载入新版？"),
    body: t("磁盘上的新版将替换这一份编辑稿，草稿就没了。"),
    ok: t("载入"),
    cancel: t("取消"),
    danger: true
  });
  if (answer !== true) return;
  const path = tab.path,
    text = draft.text,
    sig = draft.sig,
    live = () => work.open && work.tabs[work.active] === tab && tab.path === path && workDrafts.get(path) === draft;
  if (!live() || draft.saving) return;
  workRememberPosition();
  // 读不出新版就回到编辑；预览真正换成新版之后才弃稿，不再额外读第二次。
  const revision = viewerRevision + 1;
  const loaded = await openFileViewer({ file: path }, "", null, "stage", tab.raw);
  if (!live() || viewerRevision !== revision || draft.text !== text || draft.sig !== sig || draft.saving) return;
  if (!loaded) {
    workRenderEditor(tab);
    toast(t("取回失败"));
    return;
  }
  workDrafts.delete(path);
  workPaintTabs();
  if (workViewingTarget().same) workRestorePosition(workPositions.get(path));
}
async function workSaveEditor(tab) {
  const draft = tab && workDrafts.get(tab.path);
  if (!draft || draft.saving || !workDirty(tab.path)) return;
  const text = draft.text,
    // 这一趟照开始时的路径与指纹发：中途改了名，回执对应的是旧路，不能拿它去改新名下的基准
    scope = { ...draft.scope },
    seen = draft.sig;
  draft.saving = true;
  // 记下真正提交出去的那一份：回执到之前输入改回去，未结清的仍是这一份。
  draft.sent = text;
  try {
    const data = await bridge(
      "/api/work/write",
      {
        ...scope,
        seen,
        ...(draft.office
          ? { editor: "office", parts: officeEditorChanges(draft.office.parts, draft.office.extension, JSON.parse(text)) }
          : { editor: true, content: text })
      },
      AbortSignal.timeout(30000)
    );
    if (data.stale) {
      // 覆盖保护不动，但不能只报一句就把人关在死局里：稿在手里，既看不到磁盘上的新版，也带不走。
      // 给两条出路——对照两版，或把草稿复制走；点别处仍是接着改，稿不动。
      // 原件已经被外面删掉时说法与出路都不同（见 workStaleExit）
      await workStaleExit(tab, draft, data);
      return;
    }
    if (typeof data.sig !== "string" || !data.sig) throw Error(t("保存失败"));
    // 保存途中这一份改了名：内容已经写到旧路（或旧路已被移走），新名下的指纹此刻还不知道，
    // 别把旧路的回执记到新名字上；稿仍是脏的，再存一次就照新路径重发。
    if (draft.scope.path !== scope.path) return;
    draft.sig = data.sig;
    draft.base = text;
    workPaintTabs();
    if (work.open) void workRefresh();
  } catch (error) {
    toast(t`保存失败：${String(/** @type {any} */ (error).message || error).slice(0, 120)}`);
  } finally {
    draft.saving = false;
    delete draft.sent;
  }
}

/** 开头的斜杠：POSIX 的根（/Users/…）、UNC 的 //host，不算一级，拼回去时要留在前头；Windows 的 E:/ 归第一级自己带着 */
function workLead(path) {
  const lead = /^\/+/.exec(slashed(path));
  return lead ? lead[0] : "";
}
/** 路径按层拆开：E:/项目/Note → E: › 项目 › Note */
function workParts(path) {
  const text = slashed(path),
    lead = workLead(text);
  return text.slice(lead.length).split("/").filter(Boolean);
}
/** 前 end 级拼回去：POSIX 上丢了开头那一道斜杠就成了相对路径，下一趟列目录会落到桥接的工作目录去 */
function workAt(path, parts, end) {
  return workLead(path) + parts.slice(0, end).join("/");
}
/** 目录的规范写法：折叠 . 与 ..、去掉重复与末尾的斜杠；大小写照原样，显示与请求都用它 */
function workCleanDir(path) {
  const value = slashed(path);
  if (!value) return "";
  const lead = workLead(value),
    parts = [];
  for (const part of value.slice(lead.length).split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return (value.startsWith("/") ? lead : "") + parts.join("/");
}
/** 是不是同一条路径：规范写法之上，盘符与 UNC 按 Windows 语义不分大小写，POSIX 不（/tmp 与 /TMP 是两处） */
function workPathKey(path) {
  const clean = workCleanDir(path);
  return /^(?:[a-z]:|\/\/)/i.test(clean) ? clean.toLowerCase() : clean;
}
// 对话已有工作目录就用它；还没发出第一问的欢迎页跟目录签待绑的目录（组的默认目录也算）。
// 工作区说的是目录，不是对话：绑的目录没变，换对话（含首问从欢迎页发出）只换「改动」的所属，树、页签与终端都留着；
// 绑的目录变了才换根、清旧的。手选的展示根恰好已在新的绑定目录上时，也不清。
function workFollowConversation() {
  const c = currentConversation(),
    dir = slashed(currentWorkdir() || archiveDir()),
    // 同一个目录换一种写法（带 ./、末尾多一道斜杠）不算换根：首问准备后写给对话的是规范路径，
    // 这里要比「是不是同一处」，不能比字符串
    key = workPathKey(dir),
    id = c?.id || "",
    previous = work.context;
  if (previous && previous.id === id && previous.root === key) return false;
  const rootChanged = !previous || previous.root !== key;
  work.context = { id, root: key };
  if (rootChanged && workPathKey(work.root) !== key) workSetRoot(dir);
  return true;
}
// render() 在切换对话、绑定或解绑目录时都会走到这里；平时重画只比一个标记，不读盘。
function workSyncConversation() {
  if (!work.open) return;
  if (workFollowConversation()) {
    // 同一目录换对话：diff 页签归上一段，先撤再画；换根时 workSetRoot 已清过
    workSyncChangeReply();
    workPaint();
    if (work.root) void workRefresh();
  } else if (workSyncChangeReply()) {
    workPaint();
    if (work.mode === "changes") void workRefresh();
  }
}
function workEnter() {
  work.open = true;
  workFollowConversation();
  workSyncChangeReply();
  stageRender();
  // 切面立即停推流：同一帧内网页与工作区来回切换时，尺寸观察可能合并掉中间变化。
  stageWake();
  if (work.active >= 0) workActivate(work.active);
  void workRefresh();
}
function workLeave() {
  if (!work.open) return;
  work.open = false;
  workCloseViewer();
  stageRender();
}
/** 游目里开着预览时，收起、切走或换对话先把它关上：那一层是这一面的，不该跟着到别处去 */
function workCloseViewer() {
  const viewer = $("#fileViewer");
  if (!viewer?.classList?.contains("in-stage") || !isShown("#fileViewer")) return;
  workRememberPosition();
  closeFileViewer();
}
/** 预览顶栏的关闭（× 与 Esc）：关的应是「这一份文件」。工作区里从文档的引用点开的另一份没有页签，
 * 先回到页签那一份；页签本就在看，才关掉页签——否则退出新看的一份，会把原来那份一起收走。 */
function workClosePreview() {
  if (workViewingTarget().borrowed) {
    void workActivate(work.active);
    return;
  }
  workCloseTab(work.active);
}
/** 选一处目录：系统的选夹子窗（与卷宗「收入文件」同一个口，见 server/work/picker.js） */
async function workPick() {
  const context = work.context,
    root = work.root;
  try {
    const { paths } = await bridge("/api/work/pick", {});
    if (!paths?.[0] || !work.open || work.context !== context || work.root !== root) return;
    workSetRoot(paths[0]);
    workPaint();
    await workRefresh();
  } catch (error) {
    toast(t`打开失败：${String(/** @type {any} */ (error).message || error).slice(0, 80)}`);
  }
}
/** 点路径里的一级或子目录，都走这一条 */
function workEnterDir(path) {
  const root = slashed(String(path || ""));
  if (!root || workPathKey(root) === workPathKey(work.root)) return;
  workSetRoot(root);
  workPaint();
  void workRefresh();
}
// 根、列表、页签和展开状态一起换，并作废旧请求。
function workSetRoot(root) {
  workCloseViewer();
  workResetWorkspace();
  ++work.rootRev;
  work.root = workCleanDir(root);
  workResetRows();
  work.mode = "list";
}
// ---------- 列 ----------
function workResetWorkspace() {
  work.expanded.clear();
  work.branches.clear();
  workPositions.clear();
  workTextFiles.clear();
  work.creating = null;
  work.renaming = "";
  workDropInlineTicket();
  work.searchDir = "";
  for (const [path, draft] of workDrafts) if (!workDirty(path) && !draft.saving) workDrafts.delete(path);
  work.tabs = [];
  work.active = -1;
  work.changeReply = null;
  work.search = "";
  work.searchRows = [];
  work.searchStatus = "";
  workTerminalCancel();
  work.terminalText = "";
  work.terminalDir = "";
  work.terminalHistory = [];
  work.terminalHistoryAt = 0;
  work.terminalDraft = "";
  const input = /** @type {HTMLInputElement|null} */ ($("#workCommand input"));
  if (input) input.value = "";
}
// 仅展开时读取这一层；换根后迟到的结果不再生效。
async function workLoadBranch(path, animate = false) {
  // 刷新时保留上一趟成功的目录快照，直到新结果到齐，避免切面或工具刷新时文件行突然消失。
  const previous = work.branches.get(path),
    viewing = animate && work.mode === "list" && workViewingTarget(),
    request = { loading: true, entries: [], dirs: [], truncated: false, error: "", ready: false };
  if (previous?.ready) {
    request.entries = previous.entries;
    request.dirs = previous.dirs;
    request.truncated = previous.truncated;
    request.ready = true;
  }
  work.branches.set(path, request);
  if (animate) workPaintBranch(path);
  else workPaint();
  try {
    const data = await bridge("/api/archive/list", { root: path, scratch: false, depth: 1, workspace: true }, AbortSignal.timeout(8000));
    if (work.branches.get(path) !== request) return;
    Object.assign(request, { loading: false, entries: data.entries || [], dirs: data.dirs || [], truncated: !!data.truncated });
    request.ready = true;
  } catch (error) {
    if (work.branches.get(path) !== request) return;
    request.loading = false;
    request.ready = false;
    request.entries = [];
    request.dirs = [];
    request.truncated = false;
    request.error = String(error.message || error).slice(0, 160);
  }
  if (animate && !previous?.ready && work.open && work.mode === "list" && work.expanded.has(path)) workPaintBranch(path);
  else workPaint();
  if (work.creating?.dir === path) workFocusRename();
  if (viewing && workPathKey(parentDir(viewing.own)) === workPathKey(path))
    await workRefreshDiskPreview(viewing, () => work.mode === "list" && work.branches.get(path) === request);
}
// 仅点开的这一夹开合；后台刷新仍直接画，不让整棵树跟着动。
function workPaintBranch(path) {
  const find = () => $(`#workStrips [data-work-branch="${CSS.escape(path)}"]`),
    before = find(),
    row = before?.querySelector(".work-row"),
    focused = row && document.activeElement === row,
    expanded = row?.getAttribute("aria-expanded");
  morphHeight(before, workPaint, 300, find);
  const next = find()?.querySelector(".work-row");
  if (focused) next?.focus({ preventScroll: true });
  if (!inkMotionOff() && next && expanded !== next.getAttribute("aria-expanded")) {
    const arrow = next.querySelector(".work-chevron"),
      open = next.getAttribute("aria-expanded") === "true";
    arrow?.animate([{ transform: `rotate(${open ? 0 : 90}deg)` }, { transform: `rotate(${open ? 90 : 0}deg)` }], {
      duration: 160,
      easing: "ease"
    });
  }
}
function workToggleDir(path) {
  if (work.expanded.delete(path)) return workPaintBranch(path);
  work.expanded.add(path);
  void workLoadBranch(path, true);
}
function workCancelSearch() {
  work.searchController?.abort();
  work.searchController = null;
}
async function workSearch(query) {
  const rev = ++work.rev,
    root = work.root,
    scope = work.searchDir || ".";
  workCancelSearch();
  work.search = String(query || "").trim();
  work.searchRows = [];
  work.searchStatus = work.search ? t("正在翻…") : "";
  workPaint();
  if (!work.search || !root) return;
  const controller = (work.searchController = new AbortController());
  try {
    const data = await bridge(
      "/api/work/search",
      { workdir: root, path: scope, query: work.search, literal: true, limit: 200 },
      AbortSignal.any([controller.signal, AbortSignal.timeout(20000)])
    );
    if (rev !== work.rev || work.mode !== "search") return;
    work.searchRows = (data.matches || []).map(hit => {
      // 桥接回包里的路径一律相对工作区根（与工具那边的约定同一个），作用域只决定在哪里搜：
      // 再往搜索子目录上接一次会拼成 子目录/子目录/文件，点开就找不到。
      const rel = slashed(hit.file);
      const path = /^(?:[a-z]:\/|\/)/i.test(rel) ? rel : joinFile(root, rel);
      return { dir: false, name: rel.split("/").pop() || rel, path, where: parentDir(rel), note: String(hit.line) + ": " + hit.text };
    });
    const limited = data.truncated || data.skipped?.length || data.large || data.unread;
    work.searchStatus = limited ? t("搜索范围有限") : work.searchRows.length ? "" : t("没有匹配内容");
  } catch (error) {
    if (rev !== work.rev) return;
    work.searchStatus = t`目录不可用：${String(error.message || error).slice(0, 160)}`;
  } finally {
    if (work.searchController === controller) work.searchController = null;
  }
  workPaint();
}

// 换根或换面时，旧列表不可拿新根拼路径；在发出新请求前就使旧请求失效。
function workResetRows() {
  ++work.rev;
  workCancelSearch();
  work.entries = [];
  work.dirs = [];
  work.changeEntries.clear();
  work.changeFiles = [];
  work.full = false;
  work.truncated = false;
  work.error = "";
}
// 撤 diff 页签时，从当前那张出发找「最近要留下的」：先往后找，再往前找——不拿撤除前的数字下标套过滤后的新数组
function nearestKeptTab(tabs, at) {
  for (let i = at + 1; i < tabs.length; i++) if (!tabs[i].diff) return tabs[i];
  for (let i = at - 1; i >= 0; i--) if (!tabs[i].diff) return tabs[i];
  return null;
}
// 新答开始就撤去旧答的 diff 页签和列表，不动普通文件页签。
function workSyncChangeReply() {
  const id = latestChangeReply(currentConversation())?.id || null;
  if (work.changeReply === id) return false;
  work.changeReply = id;
  const active = work.tabs[work.active],
    activeAt = work.active,
    wasDiff = !!active?.diff,
    nearest = wasDiff ? nearestKeptTab(work.tabs, activeAt) : null;
  if (wasDiff) workCloseViewer();
  work.tabs = work.tabs.filter(tab => !tab.diff);
  work.active = wasDiff ? (nearest ? work.tabs.indexOf(nearest) : -1) : active ? work.tabs.indexOf(active) : -1;
  if (work.mode === "changes") workResetRows();
  // 撤掉的正是眼下这张 diff、后面还有页签：接着打开最近的一张，别把内容区留成空白。
  // 放到这一帧的活干完再做：调用方随后还要画页签、刷新列表，先让它们把位置摆好。
  if (wasDiff && work.active >= 0) {
    const next = work.tabs[work.active];
    setTimeout(() => {
      if (!work.open || work.tabs[work.active] !== next || next.diff) return;
      const viewing = workViewingTarget();
      if (viewing.same && viewing.tab === next) return;
      workActivate(work.active);
    }, 0);
  }
  return true;
}
/** 按序列化后的节点签就地对齐改动块：未变的那几步不动，选区、折叠与横向滚动都留着。 @param {Element} diffRoot @param {Element} nextRoot */
function syncDiffChildren(diffRoot, nextRoot) {
  const pool = new Map();
  for (const el of diffRoot.children) {
    const anyEl = /** @type {any} */ (el);
    const sig = anyEl._diffSig ?? (anyEl._diffSig = el.outerHTML);
    let bucket = pool.get(sig);
    if (!bucket) pool.set(sig, (bucket = []));
    bucket.push(el);
  }
  const desired = Array.from(nextRoot.children, next => {
    const anyNext = /** @type {any} */ (next),
      sig = (anyNext._diffSig = next.outerHTML);
    return pool.get(sig)?.shift() || next;
  });
  // 先撤不再需要的块（例如缺件提示），免得游标卡在旧块上，把不必挪的后续节点挨个搬动、丢掉选区。
  for (const bucket of pool.values()) for (const stale of bucket) stale.remove();
  let cursor = diffRoot.firstElementChild;
  for (const el of desired) {
    if (el === cursor) cursor = cursor.nextElementSibling;
    else diffRoot.insertBefore(el, cursor);
  }
}
// 同一答再次改了同一件：列表刷新时，正显示着的那份 diff 也换到新的一笔；没变的整块跳过、新添的接在后面，不闪也不丢选区。
function workPaintOpenDiff() {
  const tab = work.tabs[work.active];
  if (!tab?.diff || !work.open || !stageShown()) return;
  const stage = $("#fileViewerStage"),
    message = latestChangeReply(currentConversation());
  if (!message || !stage?.querySelector(".change-diff")) return;
  const html = workDiffHtml(message, tab.path);
  if (stage._workDiffHtml === html) return;
  const scrollTop = stage.scrollTop,
    scrollLeft = stage.scrollLeft,
    diffRoot = stage.querySelector(".change-diff");
  if (canSyncDom(stage) && canSyncDom(diffRoot) && diffRoot.parentElement === stage) {
    const nextRoot = elementFrom(html);
    if (nextRoot?.classList?.contains("change-diff")) {
      syncDiffChildren(diffRoot, nextRoot);
      stage._workDiffHtml = html;
      stage.scrollTop = scrollTop;
      if (typeof scrollLeft === "number") stage.scrollLeft = scrollLeft;
      return;
    }
  }
  stage._workDiffHtml = html;
  stage.innerHTML = html;
  stage.scrollTop = scrollTop;
  if (typeof scrollLeft === "number") stage.scrollLeft = scrollLeft;
}
// 版本跟着预览，不跟目录快照走。草稿、借看的文件、diff 页签以及已删的文件都不动。
async function workRefreshDiskPreview(viewing, current, manual = false) {
  const { tab, own, revision } = viewing,
    mode = work.mode;
  if (!viewing.same || !relInside(work.root, own)) return;
  const same = () =>
    current() &&
    work.open &&
    work.mode === mode &&
    revision === viewerRevision &&
    work.tabs[work.active] === tab &&
    slashed(tab.path) === own &&
    workViewingTarget().same &&
    !workDrafts.has(own);
  if (!same()) return;
  if (viewerPendingLoad?.revision === revision) {
    await viewerPendingLoad.settled;
    if (!same()) return;
  }
  const version = viewerDiskVersion;
  if (version?.revision !== revision || (mode !== "list" && !version.liveHtml)) return;
  const latest = await stampOf(localFileUrl(own));
  if (!latest || !same()) return;
  if (version.liveHtml) {
    // 后台只提示，不丢掉表单等交互状态；人主动刷新时也可重载相对资源，不拿它们作变化判据。
    if (manual) void workActivate(work.active);
    else if (version.stamp && latest !== version.stamp) {
      const hint = $("#fileViewerNote");
      if (hint) hint.textContent = t("磁盘上的网页已更新；刷新目录可重载");
    }
  } else if (latest !== version.stamp) void workActivate(work.active);
}
// 一层只要一层（depth: 1）；改动直接查这一答碰过的件。
async function workRefresh(manual = false) {
  workSyncChangeReply();
  if (work.mode === "search") return;
  if (!work.root && work.mode !== "changes") return;
  const rev = ++work.rev,
    // 锁定刷新发起时正在看的那一代，不能把随后打开的预览当成刷新目标。
    viewing = workViewingTarget();
  try {
    if (work.mode === "changes") {
      const files = workChangedFiles(),
        entries = new Map();
      // 每批只过桥一次；相对路不猜落点，读不了或没回的件不作缺件。
      for (let i = 0; i < files.length; i += 16) {
        const paths = files
          .slice(i, i + 16)
          .filter(file => changeAbsPath(file.path, ""))
          .map(file => file.path);
        if (!paths.length) continue;
        const result = await bridge("/api/archive/stat", { paths }, AbortSignal.timeout(8000)).catch(() => null);
        if (rev !== work.rev) return;
        paths.forEach((path, j) => {
          const entry = result?.entries?.[j];
          entries.set(path, entry?.kind === "unreadable" ? null : entry || null);
        });
      }
      if (rev !== work.rev) return;
      work.changeEntries = entries;
      work.changeFiles = files;
      work.full = true;
      work.error = "";
    } else {
      const data = await bridge(
        "/api/archive/list",
        { root: work.root, scratch: false, depth: 1, workspace: true },
        AbortSignal.timeout(8000)
      );
      if (rev !== work.rev) return;
      work.entries = data.entries || [];
      work.dirs = data.dirs || [];
      work.truncated = !!data.truncated;
      work.full = true;
      work.error = "";
    }
  } catch (error) {
    if (rev !== work.rev) return;
    work.entries = [];
    work.dirs = [];
    work.full = false;
    work.truncated = false;
    work.error = String(/** @type {any} */ (error).message || error).slice(0, 160);
  }
  workPaint();
  workPaintOpenDiff();
  const checking = workRefreshDiskPreview(viewing, () => rev === work.rev, manual);
  if (work.mode === "list" && rev === work.rev) {
    const paths = [...work.expanded].filter(path => {
      for (let parent = parentDir(path); parent && parent !== work.root; parent = parentDir(parent)) {
        if (!work.expanded.has(parent)) return false;
        if (parentDir(parent) === parent) return false;
      }
      return true;
    });
    for (let i = 0; i < paths.length && rev === work.rev; i += 4)
      await Promise.all(paths.slice(i, i + 4).map(path => workLoadBranch(path)));
  }
  await checking;
}
// 工具完成是现成的刷新信号：合并短时间内的通知，不起轮询，也不扫未打开的工作区。
let workRefreshTimer = 0;
/** @param {Conversation} conversation */
function workQueueRefresh(conversation) {
  if (!work.open || !stageShown() || currentConversation()?.id !== conversation.id) return;
  if (workRefreshTimer) clearTimeout(workRefreshTimer);
  workRefreshTimer = setTimeout(() => {
    workRefreshTimer = 0;
    if (work.open && stageShown() && currentConversation()?.id === conversation.id) void workRefresh();
  }, 150);
}
/** @param {Conversation} conversation @param {Step[]} steps */
function workRefreshAfterTools(conversation, steps) {
  if (steps.some(step => step.status === "done" && !step.readOnly && (step.change || TOOLS.get(step.name)?.writes)))
    workQueueRefresh(conversation);
}
/** 一条簿录 @typedef {{ dir: boolean, name: string, path: string, where?: string, note?: string, size?: number|null, when?: string, state?: string }} WorkRow */
/** 这一答的改动与改动条共用统计口径。 */
function workChangedFiles() {
  return changeStats(latestChangeReply(currentConversation())).files.map(({ path, created }) => ({ path, created }));
}
/** @param {Message} message @param {string} path */
function workDiffHtml(message, path) {
  const html = changeDiffHtml(message, path),
    missing = work.changeEntries.get(path)?.kind === "missing",
    note = missing ? `<p class="file-viewer-note">${escapeHtml(t("文件当前不存在；下方是已记录的历史操作。"))}</p>` : "";
  let head = "";
  if (html.includes('class="tool-diff"')) {
    head = `<div class="work-diff-head"><span>${t("改动前")}</span><span>${t("改动后")}</span></div>`;
  }
  return html.replace('<div class="file-viewer-text change-diff">', `<div class="file-viewer-text change-diff">${note}${head}`);
}
/** 改动那一面的条子：新建石绿、修改泥金；当前缺件用灰，不能把 stat 缺失当成这一答的删除记录。 @returns {WorkRow[]} */
function workChangeRows() {
  if (!work.full) return [];
  const rows = [];
  const base = slashed(currentConversation()?.workdir || archiveDir());
  for (const file of work.changeFiles) {
    const rel = base ? relInside(base, file.path) : "",
      entry = work.changeEntries.get(file.path),
      cut = file.path.lastIndexOf("/");
    rows.push({
      dir: false,
      name: cut < 0 ? file.path : file.path.slice(cut + 1),
      where: cut < 0 ? "" : parentDir(rel || file.path),
      path: file.path,
      size: entry ? entry.size : null,
      when: entry?.modifiedAt ? formatDay(entry.modifiedAt) : "",
      note: entry?.kind === "missing" ? t("当前不存在") : "",
      state: entry?.kind === "missing" ? "missing" : entry?.kind === "file" ? (file.created ? "add" : "mod") : ""
    });
  }
  return rows.sort((a, b) => `${a.where}/${a.name}`.localeCompare(`${b.where}/${b.name}`, "zh-CN"));
}
/** 这一眼要画的条子：夹在前、件在后 @returns {WorkRow[]} */
function workRows() {
  if (work.mode === "changes") return workChangeRows();
  if (work.mode === "search") return work.searchRows;
  return workDirectoryRows(work.root, work.dirs, work.entries);
}
function workDirectoryRows(root, dirs, entries) {
  return [
    ...dirs
      .map(dir => ({
        dir: true,
        name: dir.name,
        path: joinFile(root, dir.path),
        note: folderCountNote(dir.files, dir.folders),
        when: dir.modifiedAt ? formatDay(dir.modifiedAt) : ""
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN")),
    ...entries
      .map(entry => ({
        dir: false,
        name: entry.name,
        path: joinFile(root, entry.path),
        size: entry.size,
        when: formatDay(entry.modifiedAt)
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN"))
  ];
}
function workViewsHtml() {
  const views = [
    ["list", "工作区", "worktree"],
    ["changes", "改动", "workdiff"],
    ["search", "搜索", "search"]
  ];
  const buttons = views
    .map(([mode, label, icon]) => {
      return `<button type="button" data-work-mode="${mode}" aria-pressed="${!work.collapsed && work.mode === mode}" title="${t(label)}" aria-label="${t(label)}">${brushIcon(icon)}</button>`;
    })
    .join("");
  return `<div class="stage-views" role="group" aria-label="${t("工作区")}">${buttons}<button type="button" data-work-terminal aria-pressed="${work.terminal}" title="${t("终端")}" aria-label="${t("终端")}">${brushIcon("code")}</button></div>`;
}
function workShellHtml() {
  return `<div class="work-inner"><div class="work-rail">${workViewsHtml()}</div><div class="work-explorer"><div class="work-bar"><div id="workCrumbs" class="library-crumbs"></div><div class="work-bar-acts" role="group" aria-label="${t("目录操作")}"><button type="button" data-work-new="file" title="${t("新建文件")}" aria-label="${t("新建文件")}">${brushIcon("newfile")}</button><button type="button" data-work-new="dir" title="${t("新建文件夹")}" aria-label="${t("新建文件夹")}">${brushIcon("newdir")}</button><button type="button" data-work-refresh title="${t("刷新目录")}" aria-label="${t("刷新目录")}">${brushIcon("reload")}</button><span class="work-bar-sep" aria-hidden="true"></span><button type="button" data-work-pick title="${t("选择文件夹…")}" aria-label="${t("选择文件夹…")}">${brushIcon("folder")}</button></div></div><form id="workFind" class="hidden"><input type="search" aria-label="${t("搜索文件内容")}" placeholder="${t("搜索文件内容")}" maxlength="200"><button type="submit" title="${t("搜索")}" aria-label="${t("搜索")}">${brushIcon("search")}</button></form><div id="workStrips" class="work-tree"></div><i id="workCtxAt" class="stage-pick-at" aria-hidden="true"></i></div><div class="work-resize" role="separator" aria-orientation="vertical" aria-label="${t("调整目录栏宽度")}" tabindex="0"></div><section class="work-editor"><div class="work-tabbar"><div id="workTabs" class="work-tabs" role="tablist"></div><div id="workDocMode" class="work-docmode stage-views"></div></div><div id="workContent" class="work-content">${workEmptyBody(t("选择文件以查看"))}</div>${workTerminalHtml()}</section></div>`;
}
function workTerminalHtml() {
  const button = (action, label, icon) =>
    `<button type="button" data-work-${action} title="${t(label)}" aria-label="${t(label)}">${brushIcon(icon)}</button>`;
  return `<section id="workTerminal" class="work-terminal hidden"><div class="work-terminal-grip" role="separator" aria-orientation="horizontal" aria-label="${t("调整终端高度")}" tabindex="0"></div><div class="work-terminal-head"><span id="workTerminalShell"></span><span class="work-terminal-actions">${button("stop", "停止", "stop")}${button("clear", "清空终端", "strike")}${button("terminal-wide", "展开终端", "wide")}<button type="button" data-work-terminal title="${t("关闭")}" aria-label="${t("关闭")}">×</button></span></div><div id="workTerminalBody" class="work-terminal-body"><pre id="workTerminalOutput"></pre><form id="workCommand"><span id="workTerminalPrompt"></span><input aria-label="${t("输入指令")}" autocomplete="off" spellcheck="false"><button type="submit" title="${t("运行")}" aria-label="${t("运行")}">${brushIcon("play")}</button></form></div></section>`;
}
function workEmptyBody(text) {
  return `<div class="stage-empty work-empty">${brushIcon("folder", "work-leaf")}<span>${escapeHtml(text)}</span></div>`;
}
function workCrumbsHtml() {
  const parts = workParts(work.root),
    crumbs = [];
  if (work.mode === "changes") return t("改动");
  if (work.mode === "search") return t("搜索");
  if (!parts.length) {
    if (!work.root) return "";
    return `<button type="button" class="here" data-work-pick title="${escapeHtml(work.root)}">${escapeHtml(work.root)}</button>`;
  }
  if (work.root.startsWith("/") && !work.root.startsWith("//")) crumbs.push({ name: "/", at: "/" });
  if (parts.length > 4) crumbs.push({ name: parts[0], at: workAt(work.root, parts, 1) }, { name: "…", at: "" });
  for (let i = parts.length > 4 ? parts.length - 2 : 0; i < parts.length; i++)
    crumbs.push({ name: parts[i], at: workAt(work.root, parts, i + 1) });
  return crumbs
    .map((crumb, i) => {
      const sep = i ? `<span class="sep" aria-hidden="true">›</span>` : "";
      if (i === crumbs.length - 1)
        return `${sep}<button type="button" class="here" data-work-pick title="${escapeHtml(crumb.at)}" aria-label="${t("选择文件夹…")}">${escapeHtml(crumb.name)}</button>`;
      if (/^[a-z]:$/i.test(crumb.at) || (crumb.at.startsWith("//") && workParts(crumb.at).length < 2))
        return `${sep}<span>${escapeHtml(crumb.name)}</span>`;
      if (!crumb.at) return `${sep}<span class="sep" aria-hidden="true">…</span>`;
      return `${sep}<button type="button" data-work-dir="${escapeHtml(crumb.at)}" title="${escapeHtml(crumb.at)}">${escapeHtml(crumb.name)}</button>`;
    })
    .join("");
}
/** @param {string} dir @param {number} depth @returns {Part|null} */
function workCreatePart(dir, depth) {
  if (!work.creating || work.mode !== "list" || work.creating.dir !== dir) return null;
  const kind = work.creating.kind,
    indent = Math.min(depth, 30) * 14,
    icon = kind === "dir" ? caseFigure() : fileFigure(""),
    label = kind === "dir" ? t("新建文件夹") : t("新建文件"),
    placeholder = kind === "dir" ? t("文件夹名称") : t("文件名（如 notes.md、.gitignore）"),
    html = `<div class="work-row renaming" data-work-create="${kind}" style="--work-indent:${indent}px"><span class="work-chevron"></span><span>${icon}</span><input class="work-rename" type="text" value="" placeholder="${escapeHtml(placeholder)}" aria-label="${escapeHtml(label)}" spellcheck="false" autocomplete="off"></div>`;
  return { key: `create:${kind}:${dir}`, sig: `create:${kind}:${dir}`, html: () => html };
}
/** 夹里的提示和文件同行对齐，不能留下 syncList 看不到的裸文本。 @param {string} path @param {number} depth @returns {Part[]} */
function workBranchParts(path, depth) {
  const branch = work.branches.get(path);
  if (!branch) return [];
  const note = branch.loading && !branch.ready ? t("正在翻…") : branch.error;
  if (note) return [{ key: "status", sig: note, html: () => `<span>${escapeHtml(note)}</span>` }];
  const createPart = workCreatePart(path, depth + 1),
    parts = [...(createPart ? [createPart] : []), ...workRowParts(workDirectoryRows(path, branch.dirs, branch.entries), depth + 1)];
  if (!parts.length) {
    const empty = t("此层尚空");
    parts.push({ key: "status", sig: empty, html: () => `<span>${escapeHtml(empty)}</span>` });
  }
  if (branch.truncated) {
    const notice = t("目录列表已截断");
    parts.push({ key: "truncated", sig: notice, html: () => `<small>${escapeHtml(notice)}</small>` });
  }
  return parts;
}
/** @param {WorkRow} row @param {number} [depth] */
function workRowHtml(row, depth = 0) {
  const name = escapeHtml(row.name),
    path = escapeHtml(row.path),
    details = [row.path, row.note, row.size == null ? "" : formatFileSize(row.size), row.when].filter(Boolean).join(" · "),
    indent = Math.min(depth, 30) * 14,
    renaming = work.mode === "list" && work.renaming === row.path;
  if (row.dir) {
    const expanded = work.expanded.has(row.path),
      children = expanded
        ? workBranchParts(row.path, depth)
            .map(part => part.html())
            .join("")
        : "",
      nameHtml = renaming
        ? `<input class="work-rename" type="text" value="${name}" aria-label="${escapeHtml(t("重命名"))}" spellcheck="false" autocomplete="off">`
        : `<strong>${name}</strong>`;
    return `<div data-work-branch="${path}"><div class="work-row${renaming ? " renaming" : ""}" role="button" tabindex="${renaming ? "-1" : "0"}" data-work-dir="${path}" aria-expanded="${expanded}" style="--work-indent:${indent}px" title="${escapeHtml(details)}"><span class="work-chevron">›</span><span>${caseFigure()}</span>${nameHtml}</div>${expanded ? `<div class="work-children">${children}</div>` : ""}</div>`;
  }
  const nameHtml = renaming
    ? `<input class="work-rename" type="text" value="${name}" aria-label="${escapeHtml(t("重命名"))}" spellcheck="false" autocomplete="off">`
    : `<span class="work-name"><strong>${name}</strong>${row.where ? `<small>${escapeHtml(row.where)}</small>` : ""}${work.mode !== "list" && row.note ? `<small>${escapeHtml(row.note)}</small>` : ""}</span>`;
  return `<div class="work-row${renaming ? " renaming" : ""}" role="button" tabindex="${renaming ? "-1" : "0"}" data-work-file="${path}" style="--work-indent:${indent}px" title="${escapeHtml(details)}"><span class="work-chevron"></span><span>${fileFigure(row.name, "", row.state)}</span>${nameHtml}</div>`;
}
/** @param {WorkRow[]} rows @param {number} [depth] @returns {Part[]} */
function workRowParts(rows, depth = 0) {
  return rows.map((row, index) => {
    const html = workRowHtml(row, depth),
      renaming = work.mode === "list" && work.renaming === row.path;
    if (row.dir) {
      return {
        key: `dir:${row.path}`,
        sig: renaming ? `rename:${row.path}` : html,
        html: () => html,
        paint: (el, created) => {
          if (created) return;
          const head = /** @type {HTMLElement|null} */ (el.firstElementChild),
            expanded = work.expanded.has(row.path),
            freshHead = elementFrom(html).firstElementChild;
          if (head && freshHead) {
            const wasRenaming = head.classList.contains("renaming"),
              nowRenaming = freshHead.classList.contains("renaming");
            if (wasRenaming !== nowRenaming) head.replaceWith(freshHead);
            else if (!nowRenaming) {
              head.setAttribute("aria-expanded", String(expanded));
              head.setAttribute("title", freshHead.getAttribute("title") || "");
              head.setAttribute("style", freshHead.getAttribute("style") || "");
            }
          }
          let box = el.children[1];
          if (!expanded) {
            if (box) box.remove();
            return;
          }
          if (!box) {
            box = document.createElement("div");
            box.className = "work-children";
            el.append(box);
          }
          syncList(box, workBranchParts(row.path, depth));
        }
      };
    }
    return {
      key: work.mode === "search" ? `search:${index}:${row.path}` : `file:${row.path}`,
      sig: renaming ? `rename:${row.path}` : html,
      html: () => html,
      paint: (el, created) => {
        if (created) return;
        // 同一行内容真变了（大小、状态）也只在原地改细节，保住整行节点，双击才不会被吃掉。
        const fresh = elementFrom(html),
          wasRenaming = el.classList.contains("renaming"),
          nowRenaming = fresh.classList.contains("renaming");
        if (wasRenaming !== nowRenaming) {
          el.className = fresh.className;
          el.setAttribute("tabindex", fresh.getAttribute("tabindex") || "0");
          el.children[2]?.replaceWith(fresh.children[2]);
          return;
        }
        if (nowRenaming) return;
        const icon = el.children[1],
          nextIcon = fresh.children[1],
          nameBox = el.children[2],
          nextName = fresh.children[2];
        el.setAttribute("title", fresh.getAttribute("title") || "");
        el.setAttribute("style", fresh.getAttribute("style") || "");
        if (icon && nextIcon && icon.innerHTML !== nextIcon.innerHTML) icon.innerHTML = nextIcon.innerHTML;
        if (nameBox && nextName && nameBox.innerHTML !== nextName.innerHTML) nameBox.innerHTML = nextName.innerHTML;
      }
    };
  });
}
// 未存的改动挂在页签上：那一粒朱点自己就是保存（点它即存），不另立一枚「保存」钮——
// 工具条上都是符号，忽然夹一枚写字的方框，既不合旁边几枚的分寸，也把「览 / 源」与「编辑」隔成了两截。
/** @param {number} index */
function workSaveDotHtml(index) {
  return `<button type="button" class="work-dirty-dot" data-work-save="${index}" title="${t("保存")} · Ctrl/⌘+S" aria-label="${t("保存")}"></button>`;
}
/** @param {any} tab @param {number} index */
function workTabHtml(tab, index) {
  const dirty = !tab.diff && workDirty(tab.path),
    title = tab.path + (tab.pinned ? "" : " · " + t("双击或 Shift+Enter 固定页签")) + (dirty ? " · " + t("未保存") : "");
  return `<div class="work-tab${tab.pinned ? "" : " work-tab-preview"}${index === work.active ? " on" : ""}"><button type="button" role="tab" data-work-tab="${index}" aria-selected="${index === work.active}" title="${escapeHtml(title)}">${tab.diff ? brushIcon("workdiff") : fileFigure(tab.path.split("/").pop())}<span>${escapeHtml(tab.path.split("/").pop())}</span></button>${dirty ? workSaveDotHtml(index) : ""}<button type="button" data-work-tab-close="${index}" aria-label="${t("关闭")}">×</button></div>`;
}
// 工作区此刻「所看的那一份」：活动页签自己，还是从文档引用借看的另一份。借看不加页签、× / Esc 可退回原页签；
// 要编辑就由截出来的那枚按钮显式把这份开成页签再进编辑。「所看的是不是这一页签」只在这一处判——工具条、关闭、
// 位置记忆、转编辑与迟到的回包都读它，别再各自摸 viewerSource（漏一处就多一个隐式状态）。
function workViewingTarget() {
  const tab = work.tabs[work.active] || null,
    // 只看预览器此刻是不是落在工作区这一面；work.open 是这一面的开合，切走时先关它、再记位置，不能掺进判据
    file = viewerHost === "stage" && isShown("#fileViewer") ? slashed(viewerSource?.file || "") : "",
    // diff 页签看的是这一答的改动，没有「本份文件」；此时若从预览里又点开一份，照样算借看
    own = tab && !tab.diff ? slashed(tab.path) : "",
    same = !!file && !!own && workPathKey(file) === workPathKey(own);
  return { tab, file, own, same, revision: viewerRevision, borrowed: file && !same ? file : "" };
}
// 工具条上的「览 / 源」两枚：只在真能切的时候挂。
// 表格与 .ipynb 的源码视图只有进了编辑才有（那时是整份纯文本的编辑框）；没进编辑时表格预览按原件开头一段
// 解析（最多 400 行、200 万字符），交不出全份原文——挂着它只会把同一张表再画一遍，按下却什么也不变。
function workRawToggleHtml(active, editing) {
  if (!active || active.diff) return "";
  const kind = fileKind(active.path).view,
    ext = fileExtension(active.path);
  if (kind !== "markdown" && kind !== "html" && !(editing && (kind === "table" || ext === "ipynb"))) return "";
  const viewLabel = kind === "table" ? t("表格") : t("预览");
  return `<button type="button" data-work-raw="false" aria-pressed="${!active.raw}" title="${viewLabel}" aria-label="${viewLabel}">${brushIcon("preview")}</button><button type="button" data-work-raw="true" aria-pressed="${active.raw}" title="${t("源码")}" aria-label="${t("源码")}">${brushIcon("code")}</button>`;
}
function workPaintTabs() {
  const tabs = $("#workTabs"),
    mode = $("#workDocMode");
  if (!tabs || !mode) return;
  syncList(
    tabs,
    work.tabs.map((tab, index) => {
      const html = workTabHtml(tab, index);
      return {
        key: `${tab.diff ? "diff" : "file"}:${tab.path}`,
        sig: html,
        html: () => html,
        paint: (el, created) => {
          if (created) return;
          const button = /** @type {HTMLElement|null} */ (el.children[0]),
            close = /** @type {HTMLElement|null} */ (el.querySelector("[data-work-tab-close]")),
            selected = index === work.active,
            dirty = !tab.diff && workDirty(tab.path);
          el.classList.toggle("work-tab-preview", !tab.pinned);
          el.classList.toggle("on", selected);
          if (button) {
            button.dataset.workTab = String(index);
            button.setAttribute("aria-selected", String(selected));
            button.title = tab.path + (tab.pinned ? "" : " · " + t("双击或 Shift+Enter 固定页签")) + (dirty ? " · " + t("未保存") : "");
          }
          // 那粒朱点随脏净来去：它在页签按钮之外另立一枚，点它即存（嵌套一枚按钮会坏掉页签那一下点按）
          const dot = /** @type {HTMLElement|null} */ (el.querySelector("[data-work-save]"));
          if (dirty && !dot) close?.insertAdjacentHTML("beforebegin", workSaveDotHtml(index));
          else if (!dirty && dot) dot.remove();
          else if (dot) dot.dataset.workSave = String(index);
          if (close) close.dataset.workTabClose = String(index);
        }
      };
    })
  );
  const active = work.tabs[work.active],
    borrowed = workViewingTarget().borrowed,
    editing = active && !active.diff && workDrafts.has(active.path);
  // 借看的是另一份：不给原页签的「览 / 源」（那会切到别处的源码），只留它自己能做的
  let views = borrowed ? "" : workRawToggleHtml(active, editing);
  if (!borrowed && active?.diff && work.changeEntries.get(active.path)?.kind === "file")
    views = `<button type="button" data-work-current title="${t("查看当前文件")}" aria-label="${t("查看当前文件")}">${brushIcon("preview")}</button>`;
  let edit = "";
  if (borrowed) {
    // 借看的这一份可能在工作根之外（预览取件不限根）。编辑走 /api/work/read 的 roam:false，根外必然报
    // 「路径越出了工作目录」：给了入口就是一条必死的路，还留下一张只能看不能改的页签。根外的只当只读借看
    if (workCanEdit({ path: borrowed, diff: false }) && relInside(work.root, borrowed))
      edit = `<button type="button" data-work-edit-borrowed title="${t("编辑")}" aria-label="${t("编辑")}">${brushIcon("edit")}</button>`;
  } else if (workCanEdit(active)) {
    // 存不存看页签上那粒朱点，工具条只留进 / 出编辑这一枚
    edit = `<button type="button" data-work-edit aria-pressed="${!!editing}" title="${editing ? t("退出编辑") : t("编辑")}" aria-label="${editing ? t("退出编辑") : t("编辑")}">${brushIcon("edit")}</button>`;
  }
  stageSetHtml(mode, views + edit);
}
// 目录树重画（展开回包、工具刷新）时记住焦点落在哪一行：整树换掉后焦点会掉到 body，键盘的下一步就从别处开始了。
// 只认稳定的路径；重画前焦点已经移到工作区之外（点了工具栏、输入框）就不抢回来。
function workFocusKey() {
  if (document.activeElement?.classList?.contains("work-rename")) return null;
  const row = document.activeElement?.closest?.("#workStrips .work-row");
  if (!row) return null;
  if (row.dataset.workFile) return { file: row.dataset.workFile };
  if (row.dataset.workDir) return { dir: row.dataset.workDir };
  return null;
}
function workRestoreFocus(key) {
  if (!key) return;
  const active = document.activeElement;
  if (active && active !== document.body && active.isConnected) return;
  const row = key.file
    ? document.querySelector(`#workStrips .work-row[data-work-file="${CSS.escape(key.file)}"]`)
    : document.querySelector(`#workStrips .work-row[data-work-dir="${CSS.escape(key.dir)}"]`);
  row?.focus({ preventScroll: true });
}
// 目录排序可能挪动正在编辑的那行：同步列表引起的失焦不是用户提交。
/** @type {HTMLInputElement|null} */
let workInlineRepaint = null;
function workPaint() {
  const box = $("#stageWork");
  if (!box) return;
  const focus = workFocusKey();
  $("#stageWorkBtn").setAttribute("aria-pressed", String(work.open));
  box.classList.toggle("hidden", !work.open);
  if (!work.open) return;
  if (!$("#workContent")) box.innerHTML = workShellHtml();
  box.classList.toggle("work-collapsed", work.collapsed);
  $(".work-explorer").inert = work.collapsed;
  $(".work-resize").inert = work.collapsed;
  box.classList.toggle("work-find-mode", work.mode !== "list");
  stageSetHtml($("#workCrumbs"), workCrumbsHtml());
  $("#workFind").classList.toggle("hidden", work.mode !== "search");
  const findInput = /** @type {HTMLInputElement|null} */ ($("#workFind input"));
  if (findInput) {
    const scope = work.searchDir && work.searchDir !== "." ? work.searchDir : "";
    findInput.placeholder = scope ? t`在 ${scope} 中搜索` : t("搜索文件内容");
  }
  /** @type {HTMLButtonElement} */ for (const button of document.querySelectorAll("#stageWork [data-work-new]"))
    button.disabled = !work.root || work.mode !== "list";
  const refreshBtn = /** @type {HTMLButtonElement|null} */ ($("#stageWork [data-work-refresh]"));
  if (refreshBtn) refreshBtn.disabled = !work.root;
  const rows = workRows(),
    createPart = workCreatePart(work.root, 0);
  let empty = t("此层尚空");
  if (work.mode === "search") empty = work.searchStatus;
  else if (work.error) empty = t`目录不可用：${work.error}`;
  else if (!work.root && work.mode === "list") empty = t("选择文件夹…");
  else if (!work.full) empty = t("正在翻…");
  else if (work.mode === "changes") empty = t("这一答还没改过文件");
  let notice = "";
  if (work.mode === "list" && work.truncated) notice = t("目录列表已截断");
  else if (work.mode === "search" && rows.length && work.searchStatus) notice = work.searchStatus;
  const listParts = [...(createPart ? [createPart] : []), ...workRowParts(rows)];
  const parts = [
    ...(listParts.length
      ? listParts
      : [{ key: "empty", sig: empty, html: () => `<small class="work-tree-note">${escapeHtml(empty)}</small>` }]),
    ...(notice ? [{ key: "notice", sig: notice, html: () => `<small class="work-tree-note">${escapeHtml(notice)}</small>` }] : [])
  ];
  const inline = /** @type {HTMLInputElement|null} */ ($("#workStrips .work-rename:focus")),
    inlineTicket = work.inlineTicket,
    selection = inline && { start: inline.selectionStart, end: inline.selectionEnd, direction: inline.selectionDirection };
  workInlineRepaint = inline;
  try {
    syncList($("#workStrips"), parts);
  } finally {
    workInlineRepaint = null;
  }
  if (inline?.isConnected && inlineTicket === work.inlineTicket && document.activeElement !== inline) {
    inline.focus({ preventScroll: true });
    if (selection) inline.setSelectionRange(selection.start, selection.end, selection.direction || undefined);
  }
  // 选中态就地更新：首次点击不能替换目录行，否则浏览器可能丢掉紧随的双击。
  const active = work.tabs[work.active];
  for (const row of document.querySelectorAll("#workStrips [data-work-file]")) {
    const selected = String(
      active?.path === /** @type {HTMLElement} */ (row).dataset.workFile && active.diff === (work.mode === "changes")
    );
    if (row.getAttribute("aria-current") !== selected) row.setAttribute("aria-current", selected);
  }
  for (const button of document.querySelectorAll("#stageWork [data-work-mode]")) {
    const el = /** @type {HTMLElement} */ (button);
    el.setAttribute("aria-pressed", String(!work.collapsed && el.dataset.workMode === work.mode));
  }
  workTerminalPaint();
  workPaintTabs();
  workRestoreFocus(focus);
}
// 切走再切回也算导航，不能只凭回包时恰好还在原签就摊开对照。
let workTabNavigation = 0;
function workActivate(index, trigger = null) {
  const tab = work.tabs[index];
  if (!tab || !work.open) return;
  if (tab !== work.tabs[work.active]) workTabNavigation++;
  workRememberPosition();
  work.active = index;
  workPaint();
  if (tab.diff) {
    const message = latestChangeReply(currentConversation());
    if (!message) return;
    const html = workDiffHtml(message, tab.path);
    showInFileViewer(t`${tab.path} · 这一答的改动`, html, trigger, t("览"), "stage");
    $("#fileViewerStage")._workDiffHtml = html;
  } else if (workDrafts.has(tab.path)) workRenderEditor(tab, trigger);
  else
    return openFileViewer({ file: tab.path }, "", trigger, "stage", tab.raw).then(() => {
      if (work.open && work.tabs[work.active] === tab && workViewingTarget().same) {
        workRestorePosition(workPositions.get(tab.path));
      }
    });
}
// 单击只占一张临时页签；双击固定后，才为下一次查看留出新的临时页签。
function workOpenPath(path, trigger = null, pin = false, diff = work.mode === "changes") {
  if (!work.open || !path) return;
  const key = workPathKey(path);
  let index = work.tabs.findIndex(tab => tab.diff === diff && workPathKey(tab.path) === key);
  if (index < 0) {
    // 单击换文件只占那一张临时签，但绝不顶掉一份没存的稿：带着朱点的那张留着，另开一张（稿在，朱点就在，不必弹窗）
    index = pin ? -1 : work.tabs.findIndex(tab => !tab.pinned && (tab.diff || !workDirty(tab.path)));
    const tab = { path, diff, raw: false, pinned: pin || (!diff && workDrafts.has(path)) };
    if (index < 0) {
      index = work.tabs.length;
      work.tabs.push(tab);
    } else work.tabs[index] = tab;
  } else if (pin) {
    work.tabs[index].pinned = true;
    if (index === work.active) return workPaint();
  }
  return workActivate(index, trigger);
}
function workPinTab(index) {
  const tab = work.tabs[index];
  if (!tab || tab.pinned) return;
  tab.pinned = true;
  workPaint();
}
function workCloseTab(index) {
  const tab = work.tabs[index];
  if (!tab) return;
  const draft = tab.diff ? null : workDrafts.get(tab.path);
  if (draft?.saving) return;
  if (draft && workDirty(tab.path)) {
    void workLeaveDraft(tab).then(canLeave => {
      const current = work.tabs.indexOf(tab);
      if (!canLeave || current < 0 || workDrafts.get(tab.path) !== draft || draft.saving) return;
      workDrafts.delete(tab.path);
      workCloseTab(current);
    });
    return;
  }
  if (draft) workDrafts.delete(tab.path);
  const active = index === work.active;
  work.tabs.splice(index, 1);
  if (index < work.active) work.active--;
  if (active) {
    if (work.tabs.length) workActivate(Math.min(index, work.tabs.length - 1));
    else {
      work.active = -1;
      workCloseViewer();
    }
  }
  workPaint();
}
function workSwitch(mode) {
  if (work.mode === mode && !work.collapsed) {
    work.collapsed = true;
    return workPaint();
  }
  // 同一种面折叠后再展开：只把这一面露出来并交回焦点，输入框里没提交的字与已经搜过的那一轮都照旧。
  const same = work.mode === mode;
  work.collapsed = false;
  if (!same) {
    work.mode = mode;
    if (mode === "search") work.searchDir = "";
    workResetRows();
  }
  workPaint();
  if (mode === "search") {
    const input = /** @type {HTMLInputElement} */ ($("#workFind input"));
    if (!same) {
      input.value = work.search;
      if (work.search) void workSearch(work.search);
    }
    input.focus();
  } else if (!same) void workRefresh();
}
function workFocusRename(selectBase = false) {
  const input = /** @type {HTMLInputElement|null} */ ($("#workStrips .work-rename"));
  if (!input) return;
  if (document.activeElement !== input) input.focus({ preventScroll: true });
  const v = input.value;
  if (selectBase) {
    const dot = v.lastIndexOf(".");
    input.setSelectionRange(0, dot > 0 ? dot : v.length);
  } else input.setSelectionRange(0, v.length);
}
function workTargetCreateDir() {
  if (!work.root) return "";
  const row = document.activeElement?.closest?.("#workStrips .work-row");
  if (row?.dataset.workDir) return row.dataset.workDir;
  if (row?.dataset.workFile) return parentDir(row.dataset.workFile) || work.root;
  return work.root;
}
// 作废手上这一趟「新建 / 改名」：在飞那一次的回执从此不再管标记，标记归零。
// 只把标记清掉了、号却不作废的话，先前那一趟迟到的回执回来仍以为自己是当前这一趟，
// 会把后来这一趟刚立起的标记也清掉——输入框失焦或再按一次回车就重复发一遍。
function workDropInlineTicket() {
  work.inlineTicket++;
  work.renameSaving = false;
}
function workStartCreate(dir, kind) {
  if (work.mode !== "list" || !work.root) return;
  const targetDir = dir || workTargetCreateDir();
  if (!targetDir) return;
  work.collapsed = false;
  work.renaming = "";
  workDropInlineTicket();
  work.creating = { dir: targetDir, kind };
  if (targetDir !== work.root && !work.expanded.has(targetDir)) {
    work.expanded.add(targetDir);
    void workLoadBranch(targetDir, true);
    return;
  }
  workPaint();
  workFocusRename(false);
}
function workStartRename(path) {
  if (work.mode !== "list" || !work.root || !path || path === work.root) return;
  work.creating = null;
  workDropInlineTicket();
  work.renaming = path;
  workPaint();
  const el = document.querySelector(`#workStrips .work-row[data-work-file="${CSS.escape(path)}"]`);
  workFocusRename(!!el);
}
function workCancelInline(restoreFocusPath = "") {
  if (!work.creating && !work.renaming) return;
  const back = restoreFocusPath || work.renaming;
  work.creating = null;
  work.renaming = "";
  workDropInlineTicket();
  workPaint();
  if (back) {
    const row =
      document.querySelector(`#workStrips .work-row[data-work-file="${CSS.escape(back)}"]`) ||
      document.querySelector(`#workStrips .work-row[data-work-dir="${CSS.escape(back)}"]`);
    row?.focus({ preventScroll: true });
  }
}
function workPathMatchesPrefix(path, target, isDir) {
  return path === target || (isDir && path.startsWith(target + "/"));
}
// 改名/挪动的回包给的是相对发请求时那个根的路径（与卷宗、检索同一个口径），不能当绝对路径直接当新名字用；
// 已经绝对的照用，空或解不出才按原名拼
function workMovedPath(root, path, fallback, name) {
  const rel = slashed(String(path || ""));
  if (!rel) return joinFile(fallback, name);
  return /^(?:[a-z]:|\/)/i.test(rel) ? rel : joinFile(root, rel);
}
function workRebasePath(oldPath, newPath, isDir) {
  const oldKey = workPathKey(oldPath),
    depth = workParts(oldKey).length;
  const swap = path => {
    const key = workPathKey(path);
    if (key === oldKey) return newPath;
    if (!isDir || !key.startsWith(oldKey + "/")) return path;
    // 别按比较键的字符长度切原路径：别名的写法可能长短不同，后缀取同样的层数、保留大小写。
    return joinFile(newPath, workParts(workCleanDir(path)).slice(depth).join("/"));
  };
  for (const tab of work.tabs) tab.path = swap(tab.path);
  for (const [key, draft] of [...workDrafts.entries()]) {
    const next = swap(key);
    if (next !== key) {
      workDrafts.delete(key);
      workDrafts.set(next, draft);
    }
    // 稿跟着文件走：保存请求按 scope.path 发出，这里不改，改名之后仍往旧路径写，桥接回 stale，稿一直存不进去
    if (draft.scope) draft.scope.path = swap(draft.scope.path);
  }
  for (const [key, position] of [...workPositions.entries()]) {
    const next = swap(key);
    if (next !== key) {
      workPositions.delete(key);
      workPositions.set(next, position);
    }
  }
  // 嗅探为文本的记号按路径记：不跟着改名走，新名字下就既没有编辑入口，也显示不出保存按钮
  for (const path of [...workTextFiles]) {
    const next = swap(path);
    if (next !== path) {
      workTextFiles.delete(path);
      workTextFiles.add(next);
    }
  }
  work.expanded = new Set([...work.expanded].map(swap));
  const nextBranches = new Map();
  for (const [key, branch] of work.branches) nextBranches.set(swap(key), branch);
  work.branches = nextBranches;
  if (work.terminalDir) work.terminalDir = swap(work.terminalDir);
  // 正看着的那一份就是它：预览器的来源跟着改名，否则工具条会把它当成「借看的另一份」
  if (viewerSource?.file) {
    const file = swap(viewerSource.file);
    if (file !== viewerSource.file) viewerSource = { ...viewerSource, file };
  }
}
// 桥接回来时，手上这一次新建还能不能接着做：根代次、根与那一次新建本身都还是原来的
function workCreationStillCurrent(creating, scope, rootRev) {
  return work.creating === creating && work.root === scope && work.rootRev === rootRev;
}
async function workCommitInline() {
  if (work.renameSaving || (!work.creating && !work.renaming)) return;
  // 这一趟自己的号：回执回来只认它，别把后来那一趟的标记一起清了
  const ticket = ++work.inlineTicket,
    ownsInline = () => work.inlineTicket === ticket;
  const input = /** @type {HTMLInputElement|null} */ ($("#workStrips .work-rename")),
    rawName = input ? input.value.trim() : "";
  if (!rawName) return workCancelInline();
  if (rawName === "." || rawName === ".." || /[\\/\0]/.test(rawName)) {
    toast(t("名称不能包含斜杠或空字符"));
    workFocusRename(false);
    return;
  }
  const creating = work.creating,
    renaming = work.renaming;
  if (renaming) {
    const oldName = renaming.split("/").pop() || "";
    if (rawName === oldName) return workCancelInline(renaming);
    const isDir = !!document.querySelector(`#workStrips .work-row.renaming[data-work-dir]`);
    work.renameSaving = true;
    const scope = work.root,
      rootRev = work.rootRev;
    try {
      const res = await bridge(
        "/api/archive/move",
        { root: scope, path: renaming, name: rawName, workspace: true },
        AbortSignal.timeout(8000)
      );
      // 换过根（哪怕又回到同一路径）后，旧回执不能清新输入或重键新页签与稿。
      if (work.rootRev !== rootRev) return;
      const nextPath = workMovedPath(scope, res.path, parentDir(renaming) || scope, rawName);
      // 同根的旧操作仍要同步已经落盘的改名；输入与焦点只由当前那一趟收尾。
      if (ownsInline()) work.renaming = "";
      workRebasePath(renaming, nextPath, isDir);
      await workRefresh();
      if (work.rootRev !== rootRev || !ownsInline()) return;
      const active = work.tabs[work.active];
      if (active && workPathMatchesPrefix(active.path, nextPath, isDir)) workActivate(work.active);
      else workPaintTabs();
    } catch (error) {
      if (work.rootRev !== rootRev || !ownsInline()) return;
      toast(t`重命名失败：${String(/** @type {any} */ (error).message || error).slice(0, 120)}`);
      workFocusRename(!isDir);
    } finally {
      if (ownsInline()) work.renameSaving = false;
    }
    return;
  }
  if (!creating) return;
  // 建件要跨一趟桥接往返：回来时根可能已经换了（在 A 新建、没等回话就切到 B）。
  // 根代次、根与手上这次新建三者都对上，才接着做；清理也只清本次这一次
  const scope = work.root,
    rootRev = work.rootRev;
  work.renameSaving = true;
  try {
    if (creating.kind === "dir") {
      const dirRel = relInside(scope, creating.dir);
      await bridge(
        "/api/archive/mkdir",
        { root: scope, ...(dirRel ? { dir: dirRel } : {}), name: rawName, workspace: true, exact: true },
        AbortSignal.timeout(8000)
      );
      if (!workCreationStillCurrent(creating, scope, rootRev)) return;
      const nextDir = joinFile(creating.dir, rawName);
      work.creating = null;
      work.expanded.add(nextDir);
      await workRefresh();
      if (work.rootRev !== rootRev || !ownsInline()) return;
      const row = document.querySelector(`#workStrips .work-row[data-work-dir="${CSS.escape(nextDir)}"]`);
      row?.focus({ preventScroll: true });
    } else {
      const nextFile = joinFile(creating.dir, rawName),
        rel = relInside(scope, nextFile) || rawName;
      await bridge("/api/work/write", { workdir: scope, path: rel, content: "", create: true }, AbortSignal.timeout(8000));
      if (!workCreationStillCurrent(creating, scope, rootRev)) return;
      work.creating = null;
      await workRefresh();
      if (work.rootRev !== rootRev || !ownsInline()) return;
      workOpenPath(nextFile, null, true, false);
    }
  } catch (error) {
    if (work.rootRev !== rootRev || !ownsInline()) return;
    toast(t`创建失败：${String(/** @type {any} */ (error).message || error).slice(0, 120)}`);
    workFocusRename(false);
  } finally {
    if (ownsInline()) work.renameSaving = false;
  }
}
// 删掉若干页签之后：留下的是哪些、当前那张还在不在、新下标是哪一张。
// 按对象数「它前面还留着几张」，不拿旧下标与逐渐变短的新数组比——那样前面删掉第二张时会漏减一次
function workTabsAfterRemoval(tabs, active, removed) {
  const kept = [];
  let before = 0;
  for (let i = 0; i < tabs.length; i++) {
    if (removed(tabs[i])) continue;
    if (i < active) before++;
    kept.push(tabs[i]);
  }
  const current = tabs[active];
  return {
    tabs: kept,
    removed: !!current && removed(current),
    // 当前那张被删了就落到接替它的那一张（后面没有就退到最后一张）；本来就没有当前签的仍没有
    index: !kept.length || active < 0 ? -1 : Math.min(before, kept.length - 1)
  };
}
async function workDeletePath(targetPath, isDir) {
  if (!work.root || !targetPath || targetPath === work.root) return;
  const name = targetPath.split("/").pop() || targetPath,
    dirtyAffected = [...workDrafts.keys()].some(path => workPathMatchesPrefix(path, targetPath, isDir) && workDirty(path)),
    baseBody = isDir ? t("将一并删除其中的全部文件，且无法恢复。") : t("删除后将从磁盘移除，无法恢复。"),
    ok = await askConfirm({
      title: isDir ? t`删除文件夹「${name}」？` : t`删除文件「${name}」？`,
      body: dirtyAffected ? baseBody + "\n" + t("包含尚未保存的修改。") : baseBody,
      ok: t("删除")
    });
  if (!ok) return;
  try {
    await bridge("/api/archive/remove", { root: work.root, path: targetPath, kind: isDir ? "dir" : "file" }, AbortSignal.timeout(8000));
    for (const key of [...workDrafts.keys()]) if (workPathMatchesPrefix(key, targetPath, isDir)) workDrafts.delete(key);
    if (isDir) {
      for (const path of [...work.expanded]) if (workPathMatchesPrefix(path, targetPath, true)) work.expanded.delete(path);
      for (const path of [...work.branches.keys()]) if (workPathMatchesPrefix(path, targetPath, true)) work.branches.delete(path);
      if (work.terminalDir && workPathMatchesPrefix(work.terminalDir, targetPath, true)) work.terminalDir = "";
    }
    const gone = workTabsAfterRemoval(work.tabs, work.active, tab => workPathMatchesPrefix(tab.path, targetPath, isDir)),
      activeRemoved = gone.removed;
    work.tabs = gone.tabs;
    work.active = gone.index;
    if (!work.tabs.length) workCloseViewer();
    await workRefresh();
    if (activeRemoved && work.active >= 0) workActivate(work.active);
  } catch (error) {
    toast(t`删除失败：${String(/** @type {any} */ (error).message || error).slice(0, 120)}`);
  }
}
async function workRevealPath(path) {
  if (!path) return;
  try {
    await bridge("/api/archive/open", { file: path, reveal: true }, AbortSignal.timeout(8000));
  } catch (error) {
    toast(t`打开失败：${String(/** @type {any} */ (error).message || error).slice(0, 80)}`);
  }
}
async function workOpenNative(path) {
  if (!path) return;
  try {
    await bridge("/api/archive/open", { file: path }, AbortSignal.timeout(8000));
  } catch (error) {
    toast(t`打开失败：${String(/** @type {any} */ (error).message || error).slice(0, 80)}`);
  }
}
function workOpenTerminalAt(dir) {
  if (!dir || !work.root) return;
  work.terminalDir = slashed(dir);
  work.terminal = true;
  workPaint();
  $("#workCommand input")?.focus();
}
function workSearchInDir(dir) {
  if (!dir || !work.root) return;
  const rel = relInside(work.root, dir) || ".";
  if (work.mode !== "search") {
    work.mode = "search";
    workResetRows();
  }
  work.collapsed = false;
  work.searchDir = rel;
  workPaint();
  const input = /** @type {HTMLInputElement|null} */ ($("#workFind input"));
  if (input) {
    input.value = work.search;
    if (work.search) void workSearch(work.search);
    input.focus();
  }
}
async function workCopyPath(text) {
  if (!text) return;
  await copyAndSay(text, { ok: t("已复制路径") });
}
function workDisplayPath(path) {
  return bootstrap.work?.platform === "win32" ? path.replace(/\//g, "\\") : path;
}
function workQuotePath(path, dir) {
  if (!path) return;
  const rel = relInside(work.root, path) || path;
  pendingQuote = {
    text: t`工作区 · ${rel}`,
    model: dir ? t`工作区目录：${path}` : t`工作区文件：${path}`
  };
  renderQuote();
  persistDraft();
  $("#chatInput")?.focus();
}
function workContextMenu(event) {
  if (!work.open || work.collapsed || !work.root) return;
  const target = /** @type {HTMLElement} */ (event.target);
  if (!target.closest("#workStrips")) return;
  const row = /** @type {HTMLElement|null} */ (target.closest("#workStrips .work-row"));
  if (target.closest(".work-rename") || row?.classList.contains("renaming")) return;
  const dirPath = row?.dataset.workDir || "",
    filePath = row?.dataset.workFile || "";
  if (!row && work.mode !== "list") return;
  event.preventDefault();
  closeChipPop();
  let anchor = row || $("#workStrips");
  const at = $("#workCtxAt"),
    explorer = $(".work-explorer");
  if (at && explorer && (event.clientX || event.clientY)) {
    const rect = explorer.getBoundingClientRect();
    at.style.left = `${event.clientX - rect.left}px`;
    at.style.top = `${event.clientY - rect.top}px`;
    anchor = at;
  }
  const canTreeEdit = work.mode === "list";
  /** @type {(MenuItem|string|false|null|undefined)[]} */
  let items = [];
  if (dirPath) {
    const rel = relInside(work.root, dirPath) || dirPath;
    items = [
      canTreeEdit && { id: "newfile", label: t("新建文件…"), run: () => workStartCreate(dirPath, "file") },
      canTreeEdit && { id: "newdir", label: t("新建文件夹…"), run: () => workStartCreate(dirPath, "dir") },
      canTreeEdit && '<i class="stage-pop-rule"></i>',
      { id: "reveal", label: t("在文件管理器中显示"), note: "Shift+Alt+R", run: () => void workRevealPath(dirPath) },
      { id: "terminal", label: t("在终端中打开"), run: () => workOpenTerminalAt(dirPath) },
      { id: "search", label: t("在此文件夹中搜索"), run: () => workSearchInDir(dirPath) },
      '<i class="stage-pop-rule"></i>',
      { id: "copy-path", label: t("复制路径"), note: "Shift+Alt+C", run: () => void workCopyPath(workDisplayPath(dirPath)) },
      { id: "copy-rel", label: t("复制相对路径"), run: () => void workCopyPath(rel) },
      '<i class="stage-pop-rule"></i>',
      { id: "quote", label: t("引用到对话"), run: () => workQuotePath(dirPath, true) },
      canTreeEdit && '<i class="stage-pop-rule"></i>',
      canTreeEdit && { id: "rename", label: t("重命名…"), note: "F2", run: () => workStartRename(dirPath) },
      canTreeEdit && { id: "delete", label: t("删除"), note: "Del", danger: true, run: () => void workDeletePath(dirPath, true) }
    ];
  } else if (filePath) {
    const rel = relInside(work.root, filePath) || filePath,
      exists = work.mode !== "changes" || work.changeEntries.get(filePath)?.kind === "file";
    items = [
      exists && { id: "open", label: t("打开"), run: () => workOpenPath(filePath, row, true) },
      exists && { id: "native", label: t("以本机程序打开"), run: () => void workOpenNative(filePath) },
      exists && { id: "reveal", label: t("在文件管理器中显示"), note: "Shift+Alt+R", run: () => void workRevealPath(filePath) },
      exists && { id: "terminal", label: t("在终端中打开所在目录"), run: () => workOpenTerminalAt(parentDir(filePath) || work.root) },
      exists && '<i class="stage-pop-rule"></i>',
      { id: "copy-path", label: t("复制路径"), note: "Shift+Alt+C", run: () => void workCopyPath(workDisplayPath(filePath)) },
      { id: "copy-rel", label: t("复制相对路径"), run: () => void workCopyPath(rel) },
      '<i class="stage-pop-rule"></i>',
      { id: "quote", label: t("引用到对话"), run: () => workQuotePath(filePath, false) },
      canTreeEdit && '<i class="stage-pop-rule"></i>',
      canTreeEdit && { id: "rename", label: t("重命名…"), note: "F2", run: () => workStartRename(filePath) },
      canTreeEdit && { id: "delete", label: t("删除"), note: "Del", danger: true, run: () => void workDeletePath(filePath, false) }
    ];
  } else {
    items = [
      { id: "newfile", label: t("新建文件…"), run: () => workStartCreate(work.root, "file") },
      { id: "newdir", label: t("新建文件夹…"), run: () => workStartCreate(work.root, "dir") },
      '<i class="stage-pop-rule"></i>',
      { id: "refresh", label: t("刷新目录"), run: () => void workRefresh(true) },
      { id: "reveal", label: t("在文件管理器中显示"), run: () => void workRevealPath(work.root) },
      { id: "terminal", label: t("在终端中打开"), run: () => workOpenTerminalAt(work.root) }
    ];
  }
  const pop = openMenu(anchor, items, { align: "left", kind: "work-ctx", className: "stage-pop stage-ctx" });
  if (pop) {
    if (row) row.classList.add("ctx-target");
    $("#workStrips")?.addEventListener("scroll", closeChipPop, { once: true, passive: true });
  }
}
// 终端只是用户独立的命令区；每次仍由原有 shell 执行，不假装支持 PTY。
function workTerminalCwd() {
  return work.terminalDir || work.root;
}
function workTerminalPromptText() {
  const cwd = workTerminalCwd();
  if (!cwd) return ">";
  return bootstrap.work?.platform === "win32" ? "PS " + cwd.replace(/\//g, "\\") + ">" : cwd + " $";
}
function workTerminalPaint() {
  $(".work-rail [data-work-terminal]").setAttribute("aria-pressed", String(work.terminal));
  const terminal = $("#workTerminal"),
    wide = work.terminal && work.terminalWide;
  terminal.classList.toggle("hidden", !work.terminal);
  terminal.inert = !work.terminal;
  $("#stageWork").classList.toggle("work-terminal-wide", wide);
  $("#workContent").inert = wide;
  $(".work-tabbar").inert = wide;
  const shell = $("#workTerminalShell");
  shell.textContent = bootstrap.work?.shell || t("终端");
  const output = $("#workTerminalOutput"),
    body = $("#workTerminalBody"),
    follow = body.scrollHeight - body.scrollTop - body.clientHeight < 32;
  if (output.textContent !== work.terminalText) {
    output.textContent = work.terminalText;
    if (follow) body.scrollTop = body.scrollHeight;
  }
  const prompt = $("#workTerminalPrompt");
  prompt.textContent = work.command ? "…" : workTerminalPromptText();
  prompt.title = workTerminalCwd();
  const input = /** @type {HTMLInputElement} */ ($("#workCommand input"));
  input.readOnly = !!work.command;
  input.disabled = !work.root;
  $("#workCommand button").disabled = !!work.command || !work.root;
  $("[data-work-stop]").disabled = !work.command || work.command.stopping;
  $("[data-work-clear]").disabled = !work.terminalText;
  $("[data-work-terminal-wide]").setAttribute("aria-pressed", String(work.terminalWide));
}
function workTerminalAppend(text) {
  work.terminalText = (work.terminalText + text).slice(-60000);
  if (work.open && $("#workTerminal")) workTerminalPaint();
}
function workTerminalCancel() {
  const state = work.command;
  if (!state) return;
  work.command = null;
  state.controller.abort();
  if (state.job) void bridge("/api/work/check", { ...state.job, stop: true }, AbortSignal.timeout(8000)).catch(() => {});
}
function workTerminalStop() {
  const state = work.command;
  if (!state || state.stopping) return;
  state.stopping = true;
  if (!state.job) state.controller.abort();
  workTerminalPaint();
}
// 仅独立 cd 的字面目录在前端会话里延续，不模拟变量、管道、复合脚本或 shell 全局状态。
function workTerminalCd(command) {
  const match = /^(?:cd|chdir|set-location)\s+(.+)$/i.exec(command.trim());
  if (!match || (bootstrap.work?.platform !== "win32" && !/^cd\s/.test(command.trim()))) return null;
  let raw = match[1].trim();
  if (/^(['"]).*\1$/.test(raw)) raw = raw.slice(1, -1);
  else if (/\s/.test(raw)) return null;
  if (!raw || /^-/.test(raw) || /[\r\n'"`$;&|<>*?()]/.test(raw)) return null;
  if (bootstrap.work?.platform !== "win32" && raw.includes("\\")) return null;
  return raw;
}
function workTerminalRecall(direction, input) {
  const history = work.terminalHistory;
  if (!history.length) return;
  if (work.terminalHistoryAt === history.length) work.terminalDraft = input.value;
  work.terminalHistoryAt = Math.max(0, Math.min(history.length, work.terminalHistoryAt + direction));
  input.value = history[work.terminalHistoryAt] ?? work.terminalDraft;
  input.setSelectionRange(input.value.length, input.value.length);
}
async function workRunCommand(command) {
  command = command.trim();
  const cwd = workTerminalCwd();
  if (work.command || !cwd || !command) return;
  if (work.terminalHistory.at(-1) !== command) work.terminalHistory = [...work.terminalHistory, command].slice(-100);
  work.terminalHistoryAt = work.terminalHistory.length;
  work.terminalDraft = "";
  const prompt = workTerminalPromptText(),
    state = { controller: new AbortController(), job: null, stopping: false };
  work.command = state;
  const signal = state.controller.signal;
  workTerminalAppend((work.terminalText && !work.terminalText.endsWith("\n") ? "\n" : "") + prompt + " " + command + "\n");
  if (work.open) $("#workTerminalBody").scrollTop = $("#workTerminalBody").scrollHeight;
  try {
    const cd = workTerminalCd(command);
    if (cd !== null) {
      const result = await bridge(
        "/api/work/terminal-dir",
        { workdir: cwd, path: cd },
        AbortSignal.any([signal, AbortSignal.timeout(8000)])
      );
      if (work.command === state) work.terminalDir = slashed(result.workdir);
      return;
    }
    let result = await bridge(
      "/api/work/run",
      { workdir: cwd, command, background: true, terminal: true, sandbox: false },
      AbortSignal.any([signal, AbortSignal.timeout(8000)])
    );
    if (result.id && result.key) state.job = { id: result.id, key: result.key };
    if (work.command !== state) {
      if (state.job && result.running)
        void bridge("/api/work/check", { ...state.job, stop: true }, AbortSignal.timeout(8000)).catch(() => {});
      return;
    }
    for (;;) {
      // 桥接在终端模式交的是按到达先后合成的同一条流；stdout 为空时才退回 stderr（旧桥接）。
      workTerminalAppend(result.stdout || result.stderr || "");
      // 进程退了不等于输出交齐：桥接一次只交一段，还有后续就接着领（见 backgroundReport 的 more）。
      if (!result.running && !result.more) break;
      if (!state.job) throw Error(t("终端指令编号已失效"));
      result = await bridge(
        "/api/work/check",
        { ...state.job, stop: state.stopping, wait: state.stopping ? 0 : 1 },
        AbortSignal.any([signal, AbortSignal.timeout(8000)])
      );
      if (work.command !== state) return;
    }
    // 自然退出、确认停止与结果未知分开报：点停止时若进程已自己退了，回执里没有 stopped，不能一律写成「已停止」。
    const status = result.timedOut ? t("执行超时") : result.stopped ? t("已停止") : t`退出码：${result.exitCode}`;
    workTerminalAppend((work.terminalText.endsWith("\n") ? "" : "\n") + "[" + status + "]\n");
  } catch (error) {
    if (work.command !== state) return;
    if (state.job) void bridge("/api/work/check", { ...state.job, stop: true }, AbortSignal.timeout(8000)).catch(() => {});
    workTerminalAppend((state.stopping ? t("停止请求已发出，结果未知") : String(error.message || error)) + "\n");
  } finally {
    if (work.command === state) {
      work.command = null;
      if (work.open) {
        workTerminalPaint();
        void workRefresh();
      }
    }
  }
}
function bindWork() {
  $("#stageWorkBtn").addEventListener("click", () => {
    if (!work.open) return workEnter();
    workLeave();
    stageWake();
  });
  const box = $("#stageWork");
  window.addEventListener("beforeunload", event => {
    if (![...workDrafts.keys()].some(workDirty)) return;
    event.preventDefault();
    event.returnValue = "";
  });
  box.addEventListener("click", event => {
    const target = /** @type {HTMLElement} */ (event.target),
      newKind = /** @type {HTMLElement|null} */ (target.closest("[data-work-new]"));
    if (newKind) return workStartCreate(workTargetCreateDir(), /** @type {"file"|"dir"} */ (newKind.dataset.workNew));
    if (target.closest("[data-work-refresh]")) return void workRefresh(true);
    const mode = /** @type {HTMLElement|null} */ (target.closest("[data-work-mode]"));
    if (mode) return void workSwitch(/** @type {any} */ (mode.dataset.workMode));
    if (target.closest("[data-work-pick]")) return void workPick();
    if (target.closest("[data-work-terminal]")) {
      work.terminal = !work.terminal;
      workPaint();
      if (work.terminal) $("#workCommand input").focus();
      return;
    }
    if (target.closest("[data-work-stop]")) return workTerminalStop();
    if (target.closest("[data-work-clear]")) {
      work.terminalText = "";
      return workTerminalPaint();
    }
    if (target.closest("[data-work-terminal-wide]")) {
      work.terminalWide = !work.terminalWide;
      return workTerminalPaint();
    }
    const close = /** @type {HTMLElement|null} */ (target.closest("[data-work-tab-close]"));
    if (close) return workCloseTab(Number(close.dataset.workTabClose));
    const tab = /** @type {HTMLElement|null} */ (target.closest("[data-work-tab]"));
    if (tab) return workActivate(Number(tab.dataset.workTab), tab);
    const current = target.closest("[data-work-current]");
    if (current) {
      const active = work.tabs[work.active];
      if (active?.diff && work.changeEntries.get(active.path)?.kind === "file") workOpenPath(active.path, current, false, false);
      return;
    }
    const save = /** @type {HTMLElement|null} */ (target.closest("[data-work-save]"));
    // 页签上那粒点：存的是它自家的那一份，未必是眼前这份
    if (save) return void workSaveEditor(work.tabs[Number(save.dataset.workSave)]);
    const stale = /** @type {HTMLElement|null} */ (target.closest("[data-work-stale]"));
    if (stale) return void workStaleAction(/** @type {"edit"|"load"} */ (stale.dataset.workStale));
    if (target.closest("[data-work-edit]")) return void workToggleEditor();
    const borrow = /** @type {HTMLElement|null} */ (target.closest("[data-work-edit-borrowed]"));
    if (borrow) {
      // 借看的一份：显式开成页签（固定）再进编辑；不开页签就直接编辑，稿会挂在一张不存在的页签下。
      // 回包时核对根没换过、原文件仍是当前页签：不能对新的工作区或另一份文件进编辑。
      const file = workViewingTarget().borrowed,
        rootRev = work.rootRev;
      if (file)
        void Promise.resolve(workOpenPath(file, borrow, true, false)).then(() => {
          if (!work.open || work.rootRev !== rootRev) return;
          return workToggleEditor(file);
        });
      return;
    }
    const raw = /** @type {HTMLElement|null} */ (target.closest("[data-work-raw]"));
    if (raw && work.tabs[work.active]) {
      work.tabs[work.active].raw = raw.dataset.workRaw === "true";
      return workActivate(work.active, raw);
    }
    if (target.closest(".work-rename") || target.closest(".work-row.renaming")) return;
    const dir = /** @type {HTMLElement|null} */ (target.closest("[data-work-dir]"));
    if (dir) return void (dir.closest("#workCrumbs") ? workEnterDir(dir.dataset.workDir) : workToggleDir(dir.dataset.workDir));
    const file = /** @type {HTMLElement|null} */ (target.closest("[data-work-file]"));
    if (file) return void workOpenPath(file.dataset.workFile, file, event.detail > 1);
  });
  box.addEventListener("dblclick", event => {
    const target = /** @type {HTMLElement} */ (event.target),
      file = /** @type {HTMLElement|null} */ (target.closest("[data-work-file]")),
      tab = /** @type {HTMLElement|null} */ (target.closest("[data-work-tab]"));
    if (file) workOpenPath(file.dataset.workFile, file, true);
    else if (tab) workPinTab(Number(tab.dataset.workTab));
  });
  box.addEventListener("pointerdown", event => {
    const target = /** @type {HTMLElement} */ (event.target);
    const vertical = target.classList.contains("work-terminal-grip");
    if ((!vertical && !target.classList.contains("work-resize")) || event.button !== 0) return;
    if (vertical && work.terminalWide) return;
    const start = vertical ? event.clientY : event.clientX,
      width = vertical ? $("#workTerminal").getBoundingClientRect().height : $(".work-explorer").getBoundingClientRect().width;
    target.setPointerCapture(event.pointerId);
    const move = e =>
      box.style.setProperty(
        vertical ? "--work-terminal-height" : "--work-tree-width",
        Math.max(112, width + (vertical ? start - e.clientY : e.clientX - start)) + "px"
      );
    const end = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("lostpointercapture", end);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("lostpointercapture", end);
    event.preventDefault();
  });
  box.addEventListener("input", event => {
    const input = /** @type {HTMLInputElement} */ (event.target);
    if (input.matches("#workFind input") && !input.value.trim()) void workSearch("");
  });
  box.addEventListener("submit", event => {
    const form = /** @type {HTMLFormElement} */ (event.target);
    if (form.id !== "workFind" && form.id !== "workCommand") return;
    event.preventDefault();
    const input = form.querySelector("input");
    if (form.id === "workFind") void workSearch(input.value);
    else if (!work.command && input.value.trim()) {
      const command = input.value;
      input.value = "";
      void workRunCommand(command);
    }
  });
  box.addEventListener("contextmenu", workContextMenu);
  box.addEventListener("focusout", event => {
    const input = /** @type {HTMLElement} */ (event.target);
    if (!input.classList.contains("work-rename") || input === workInlineRepaint || work.renameSaving) return;
    if (!work.creating && !work.renaming) return;
    void workCommitInline();
  });
  box.addEventListener("keydown", event => {
    const input = /** @type {HTMLInputElement} */ (event.target);
    if (event.isComposing) return;
    if (input.classList.contains("work-rename")) {
      if (event.key === "Enter") {
        event.preventDefault();
        void workCommitInline();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        workCancelInline();
      }
      return;
    }
    const active = work.tabs[work.active];
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      event.key.toLowerCase() === "s" &&
      active &&
      !active.diff &&
      workDrafts.has(active.path) &&
      !input.matches("#workCommand input")
    ) {
      event.preventDefault();
      void workSaveEditor(active);
      return;
    }
    if (input.matches("#workCommand input")) {
      if (
        event.ctrlKey &&
        event.key.toLowerCase() === "c" &&
        work.command &&
        input.selectionStart === input.selectionEnd &&
        !window.getSelection()?.toString()
      ) {
        event.preventDefault();
        workTerminalStop();
      } else if (
        !work.command &&
        !event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        ["ArrowUp", "ArrowDown"].includes(event.key)
      ) {
        event.preventDefault();
        workTerminalRecall(event.key === "ArrowUp" ? -1 : 1, input);
      } else if (event.ctrlKey && event.key.toLowerCase() === "l") {
        event.preventDefault();
        work.terminalText = "";
        workTerminalPaint();
      }
      return;
    }
    if (input.classList.contains("work-terminal-grip") && ["ArrowUp", "ArrowDown"].includes(event.key) && !work.terminalWide) {
      event.preventDefault();
      box.style.setProperty(
        "--work-terminal-height",
        Math.max(112, $("#workTerminal").getBoundingClientRect().height + (event.key === "ArrowUp" ? 16 : -16)) + "px"
      );
      return;
    }
    if (["ArrowLeft", "ArrowRight"].includes(event.key) && /** @type {HTMLElement} */ (event.target).classList.contains("work-resize")) {
      const width = $(".work-explorer").getBoundingClientRect().width;
      box.style.setProperty("--work-tree-width", Math.max(112, width + (event.key === "ArrowLeft" ? -12 : 12)) + "px");
      event.preventDefault();
      return;
    }
    // 临时页签的键盘固定：Enter 仍只是选签（浏览器对按钮的默认激活），Shift+Enter 才固定，与双击同一条路。
    const tabButton = /** @type {HTMLElement|null} */ (event.target)?.closest?.("[data-work-tab]");
    if (tabButton && event.key === "Enter" && event.shiftKey) {
      event.preventDefault();
      return workPinTab(Number(tabButton.dataset.workTab));
    }
    const row = /** @type {HTMLElement|null} */ (/** @type {HTMLElement} */ (event.target).closest(".work-row")),
      key = event.key.toLowerCase();
    if (event.shiftKey && event.altKey && !event.ctrlKey && !event.metaKey && (key === "r" || key === "c")) {
      const targetPath = row?.dataset.workFile || row?.dataset.workDir || (!active?.diff ? active?.path : "") || work.root;
      if (!targetPath) return;
      event.preventDefault();
      if (key === "r") void workRevealPath(targetPath);
      else void workCopyPath(workDisplayPath(targetPath));
      return;
    }
    if (row && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const rowPath = row.dataset.workFile || row.dataset.workDir || "";
      if (event.key === "F2" && rowPath && work.mode === "list") {
        event.preventDefault();
        return workStartRename(rowPath);
      }
      if (event.key === "Delete" && rowPath && (work.mode === "list" || (work.mode === "search" && row.dataset.workFile))) {
        event.preventDefault();
        return void workDeletePath(rowPath, !!row.dataset.workDir);
      }
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    if (!row) return;
    event.preventDefault();
    if (event.key === "Enter" && row.dataset.workFile) workOpenPath(row.dataset.workFile, row, true);
    else row.click();
  });
}
