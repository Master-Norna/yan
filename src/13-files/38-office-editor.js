// Office 编辑只暴露可独立写回的文字与单元格，不将抽出的 Markdown 当原件。
/** @typedef {{part:string,label:string,value:string,related:string[],source?:string,group?:string,set:(value:string)=>void}} OfficeField */
// ODF 的空白不按 XML 原样显示：段落首尾的空白与连续空格会被折叠，额外的空格要用 <text:s text:c="n"/>
// 表示（ODF 1.3 §6.1.2–6.1.3）。读只认由纯文字与 text:s 组成的段落——文字里带首尾/连续空格、tab、
// 换行或别的元素就返回 null，不开放这一段，免得把显示值读歪；写把空格一律编成 text:s，文字节点里不留空格，
// 存出去再读回来还是同一串。
const ODF_TEXT_NS = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
function odfText(node) {
  let text = "";
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      const value = child.textContent;
      if (/  |^ | $/.test(value) || /[\u0000-\u001f]/.test(value)) return null;
      text += value;
    } else if (child.localName === "s" && child.namespaceURI === ODF_TEXT_NS && !child.children.length) {
      const count = Number(child.getAttributeNS(ODF_TEXT_NS, "c") || 1);
      if (!Number.isSafeInteger(count) || count < 1 || count > 1000000) return null;
      text += " ".repeat(count);
    } else return null;
  }
  return text;
}
function setOdfText(node, value) {
  const doc = node.ownerDocument,
    prefix = node.prefix || "text";
  while (node.firstChild) node.removeChild(node.firstChild);
  for (const part of value.split(/( +)/)) {
    if (!part) continue;
    if (/^ +$/.test(part)) {
      const space = doc.createElementNS(ODF_TEXT_NS, `${prefix}:s`);
      if (part.length > 1) space.setAttributeNS(ODF_TEXT_NS, `${prefix}:c`, String(part.length));
      node.appendChild(space);
    } else node.appendChild(doc.createTextNode(part));
  }
}
function officeEditorModel(parts, extension) {
  /** @type {Map<string, Document>} */
  const docs = new Map(Object.entries(parts).map(([name, xml]) => [name, parseXml(String(xml))]));
  /** @type {OfficeField[]} */
  const fields = [];
  let chars = 0;
  const add = (part, label, value, set, related = [], source = undefined, group = undefined) => {
    if (/[\u0000-\u001f]/.test(value)) return;
    chars += value.length;
    if (fields.length >= 2000 || chars > 200000) throw Error(t("可编辑项目过多，请使用本机程序"));
    fields.push({ part, label, value, set, related, source, group });
  };
  const simpleText = node => node && !node.children.length && !/[\u0000-\u001f]/.test(node.textContent);
  const replaceText = (node, value) => {
    node.textContent = value;
    node.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve");
  };
  const inside = (node, names) => {
    for (let parent = node.parentElement; parent; parent = parent.parentElement) if (names.includes(parent.localName)) return true;
    return false;
  };
  const number = value => /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value));
  const requireNumber = value => {
    if (!number(value)) throw Error(t("数字单元格只能输入有效数字"));
    return value;
  };
  if (extension === "docx") {
    const part = "word/document.xml",
      doc = docs.get(part);
    if (!doc) throw Error(t("此文档没有可安全编辑的内容"));
    let i = 0;
    for (const runs of docxSourceModel(doc).values()) {
      i++;
      let previous = null,
        previousStyle = "",
        group = "";
      for (const run of runs) {
        const node = run.editable;
        if (!node) continue;
        const style = xmlKids(run.node, "rPr")[0]?.outerHTML || "";
        // 预览会略去书签、批注等范围边界；只合并 XML 中真正相邻的可编辑 run。
        if (!previous || run.node.previousElementSibling !== previous || style !== previousStyle) group = run.source;
        previous = run.node;
        previousStyle = style;
        add(part, t("段落") + " " + i + " · " + run.ordinal, node.textContent, value => replaceText(node, value), [], run.source, group);
      }
    }
  } else if (extension === "xlsx") {
    const sharedPart = "xl/sharedStrings.xml",
      bookPart = "xl/workbook.xml",
      shared = docs.get(sharedPart),
      strings = shared ? xmlDeep(shared, "si") : [],
      workbook = docs.get(bookPart),
      rels = docs.get("xl/_rels/workbook.xml.rels"),
      targets = new Map(
        rels
          ? xmlDeep(rels, "Relationship")
              .filter(rel => rel.getAttribute("TargetMode") !== "External")
              .map(rel => [rel.getAttribute("Id"), "xl/" + String(rel.getAttribute("Target")).replace(/^\/?xl\//, "")])
          : []
      ),
      names = new Map(
        workbook ? xmlDeep(workbook, "sheet").map(sheet => [targets.get(sheet.getAttribute("r:id")), sheet.getAttribute("name")]) : []
      ),
      related = workbook ? [bookPart] : [];
    const recalc = () => {
      if (!workbook) return;
      const root = workbook.documentElement;
      let calc = xmlKids(root, "calcPr")[0];
      if (!calc) {
        calc = workbook.createElementNS(root.namespaceURI, root.prefix ? root.prefix + ":calcPr" : "calcPr");
        calc.setAttribute("calcId", "0");
        const following = [
          "oleSize",
          "customWorkbookViews",
          "pivotCaches",
          "smartTagPr",
          "smartTagTypes",
          "webPublishing",
          "fileRecoveryPr",
          "webPublishObjects",
          "extLst"
        ];
        const next = [...root.children].find(child => following.includes(child.localName));
        root.insertBefore(calc, next || null);
      }
      calc.setAttribute("fullCalcOnLoad", "1");
    };
    for (const [part, doc] of docs) {
      if (!xlsxSheetPart(part)) continue;
      const ns = doc.documentElement.namespaceURI;
      // 数组/数据表公式的覆盖范围可能含无 f 的缓存格；整张表留给原程序，避免把缓存格当数据格。
      if (xmlDeep(doc, "f").some(f => ["array", "dataTable"].includes(f.getAttribute("t")))) continue;
      if (xmlDeep(doc, "sheetProtection").length) continue;
      for (const [index, cell] of xmlDeep(doc, "c").entries()) {
        const ref = cell.getAttribute("r"),
          kind = cell.getAttribute("t") || "n",
          v = xmlKids(cell, "v")[0];
        if (
          cell.namespaceURI !== ns ||
          cell.parentElement?.localName !== "row" ||
          !ref ||
          !/^[A-Z]+[1-9]\d*$/.test(ref) ||
          xmlKids(cell, "f").length ||
          xmlKids(cell, "extLst").length ||
          cell.hasAttribute("cm") ||
          cell.hasAttribute("vm")
        )
          continue;
        const label = (names.get(part) || part.split("/").pop()) + " · " + ref;
        if (kind === "n" && v && simpleText(v) && number(v.textContent)) {
          add(
            part,
            label,
            v.textContent,
            value => {
              v.textContent = requireNumber(value);
              recalc();
            },
            related,
            String(index)
          );
        } else if (kind === "s" && v && /^\d+$/.test(v.textContent)) {
          const item = strings[Number(v.textContent)],
            node = item && xmlKids(item, "t")[0];
          if (!item || item.children.length !== 1 || !simpleText(node)) continue;
          add(
            part,
            label,
            node.textContent,
            value => {
              const inline = doc.createElementNS(ns, cell.prefix ? cell.prefix + ":is" : "is"),
                text = doc.createElementNS(ns, cell.prefix ? cell.prefix + ":t" : "t");
              replaceText(text, value);
              inline.appendChild(text);
              cell.replaceChild(inline, v);
              cell.setAttribute("t", "inlineStr");
              // 两个计数都是可选的；转换为独立字符串后移除旧计数，不改任何其他单元格的共享索引。
              shared.documentElement.removeAttribute("count");
              shared.documentElement.removeAttribute("uniqueCount");
              recalc();
            },
            [...related, sharedPart],
            String(index)
          );
        } else if (kind === "inlineStr") {
          const item = xmlKids(cell, "is")[0],
            node = item && xmlKids(item, "t")[0];
          if (item?.children.length === 1 && simpleText(node))
            add(
              part,
              label,
              node.textContent,
              value => {
                replaceText(node, value);
                recalc();
              },
              related,
              String(index)
            );
        }
      }
    }
  } else {
    const part = "content.xml",
      doc = docs.get(part);
    if (!doc) throw Error(t("此文档没有可安全编辑的内容"));
    const textNS = "urn:oasis:names:tc:opendocument:xmlns:text:1.0",
      tableNS = "urn:oasis:names:tc:opendocument:xmlns:table:1.0",
      officeNS = "urn:oasis:names:tc:opendocument:xmlns:office:1.0";
    const body = doc.getElementsByTagNameNS(officeNS, "body")[0];
    if (!body) throw Error(t("此文档没有可安全编辑的内容"));
    const ids = odfSourceMap(doc);
    if (extension === "odt") {
      const paragraphs = [...body.getElementsByTagNameNS(textNS, "*")].filter(node => ["p", "h"].includes(node.localName));
      for (const [i, node] of paragraphs.entries()) {
        const value = odfText(node);
        if (value !== null && !inside(node, ["tracked-changes", "annotation", "section"]))
          add(part, t("段落") + " " + (i + 1), value, value => setOdfText(node, value), [], ids.get(node));
      }
    } else {
      for (const table of body.getElementsByTagNameNS(tableNS, "table")) {
        if (inside(table, ["table"]) || table.getAttributeNS(tableNS, "protected") === "true") continue;
        // 矩阵公式只在锚格写 table:formula 与 matrix 跨度，覆盖范围内的结果格看着像普通数据格；
        // 改写它们会拆掉矩阵，整张表留给本机程序，与 XLSX 的数组公式同一种处理。
        if (
          [...table.getElementsByTagNameNS(tableNS, "table-cell")].some(
            cell =>
              cell.hasAttributeNS(tableNS, "number-matrix-columns-spanned") || cell.hasAttributeNS(tableNS, "number-matrix-rows-spanned")
          )
        )
          continue;
        let r = 0;
        for (const row of table.getElementsByTagNameNS(tableNS, "table-row")) {
          if (inside(row, ["table-cell"])) continue;
          const repeated = Number(row.getAttributeNS(tableNS, "number-rows-repeated") || 1);
          if (!Number.isSafeInteger(repeated) || repeated < 1 || r + repeated > 1048576) break;
          let c = 0;
          for (const cell of [...row.children].filter(
            node => node.namespaceURI === tableNS && ["table-cell", "covered-table-cell"].includes(node.localName)
          )) {
            const count = Number(cell.getAttributeNS(tableNS, "number-columns-repeated") || 1),
              node = cell.getElementsByTagNameNS(textNS, "p")[0],
              kind = cell.getAttributeNS(officeNS, "value-type");
            if (!Number.isSafeInteger(count) || count < 1 || c + count > 16384) break;
            if (
              repeated === 1 &&
              count === 1 &&
              cell.localName === "table-cell" &&
              !cell.hasAttributeNS(tableNS, "formula") &&
              !cell.hasAttributeNS(tableNS, "number-columns-spanned") &&
              !cell.hasAttributeNS(tableNS, "number-rows-spanned") &&
              cell.children.length === 1 &&
              node &&
              odfText(node) !== null
            ) {
              const label = (table.getAttributeNS(tableNS, "name") || "") + " · " + xlsxRef(c, r),
                text = odfText(node);
              if (kind === "string" && !cell.hasAttributeNS(officeNS, "string-value"))
                add(part, label, text, value => setOdfText(node, value), [], ids.get(cell));
              else if (kind === "float" && number(node.textContent) && node.textContent === cell.getAttributeNS(officeNS, "value"))
                add(
                  part,
                  label,
                  node.textContent,
                  value => {
                    node.textContent = requireNumber(value);
                    cell.setAttributeNS(officeNS, "office:value", value);
                  },
                  [],
                  ids.get(cell)
                );
            }
            c += count;
          }
          r += repeated;
        }
      }
    }
  }
  if (!fields.length) throw Error(t("此文档没有可安全编辑的内容"));
  return { docs, fields };
}
function officeEditorChanges(parts, extension, values) {
  const { docs, fields } = officeEditorModel(parts, extension),
    changed = new Set(),
    output = {};
  if (!Array.isArray(values) || values.length !== fields.length) throw Error(t("此文档没有可安全编辑的内容"));
  let chars = 0;
  for (const [i, field] of fields.entries()) {
    if (typeof values[i] !== "string" || /[\u0000-\u001f]/.test(values[i])) throw Error(t("文档编辑不支持控制字符或换行"));
    chars += values[i].length;
    if (chars > 200000) throw Error(t("可编辑项目过多，请使用本机程序"));
    for (const part of [field.part, ...field.related]) output[part] = parts[part];
    if (values[i] === field.value) continue;
    field.set(values[i]);
    for (const part of [field.part, ...field.related]) changed.add(part);
  }
  const serializer = new XMLSerializer();
  for (const part of changed) {
    // Document 的 open() 与项目宽松 DOM 声明里的 EventTarget.open 冲突；实际 DOM Document 是合法的 Node。
    const xml = serializer.serializeToString(/** @type {Node} */ (/** @type {unknown} */ (docs.get(part))));
    parseXml(xml);
    output[part] = xml;
  }
  return output;
}

// 抽取时暂记可编辑节点的标识，走原有预览渲染，再在文字节点中换回原字。
// 标识来自同一份 XML 快照，不根据显示文字或表头猜测写回位置。
async function officeInlinePreview(reader, name, parts, extension, fields) {
  const bytes = new Uint8Array(await (await reader.blob()).arrayBuffer()),
    snapshot = await unzipDocument(bytes, path => Object.hasOwn(parts, path));
  for (const [path, xml] of Object.entries(parts)) {
    if (snapshot.get(path) !== String(xml).replace(/^\uFEFF/, "")) throw Error(t("原文件已被修改，未覆盖；请保留编辑稿，确认原件后再改"));
  }
  const prefix = "YANFIELD" + crypto.randomUUID().replace(/-/g, "") + "X",
    bySource = new Map(fields.map((field, index) => [field.part + "#" + field.source, index])),
    /** @type {Map<number, {shown:string,format:((value:string)=>string)|null}>} */
    marks = new Map();
  const mark = (part, source, shown, format = null) => {
    const index = bySource.get(part + "#" + source);
    if (index === undefined || marks.has(index)) return shown;
    marks.set(index, { shown: String(shown), format });
    return prefix + index + "Z";
  };
  const text = await extractZipDocumentText(extension, bytes, mark);
  if (text.length > MAX_EXTRACTED_CHARS) throw Error(t("可编辑项目过多，请使用本机程序"));
  const html = await fileViewerBody(reader, name, "doc", viewerRevision, { text: trimExtractedText(text), bytes }),
    template = document.createElement("template"),
    pattern = new RegExp(prefix + "(\\d+)Z", "g");
  template.innerHTML = html;
  // 文档正文可能有 Markdown 内嵌 HTML；只认本次抽取后由我们建立的索引。
  for (const el of template.content.querySelectorAll("[data-office-field], [contenteditable]")) {
    el.removeAttribute("data-office-field");
    el.removeAttribute("contenteditable");
  }
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT),
    nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  /** @type {{indices:number[],shown:string,format:((value:string)=>string)|null}[]} */
  const groups = [];
  const used = new Set();
  for (const node of nodes) {
    const value = node.textContent,
      matches = [...value.matchAll(pattern)];
    if (!matches.length) continue;
    if (node.parentElement?.closest("a, .katex, .math-block, script, style, button, textarea, select")) {
      throw Error(t("此文档没有可安全编辑的内容"));
    }
    const fragment = document.createDocumentFragment();
    let at = 0;
    for (let i = 0; i < matches.length; i++) {
      const match = matches[i],
        index = Number(match[1]),
        indices = [index];
      if (!marks.has(index) || used.has(index)) throw Error(t("此文档没有可安全编辑的内容"));
      fragment.append(document.createTextNode(value.slice(at, match.index)));
      at = match.index + match[0].length;
      // Word 中相邻且同样式的 run 合成一个编辑面；仍按原 run 分别写回。
      while (fields[index].group && matches[i + 1]?.index === at) {
        const next = Number(matches[i + 1][1]);
        if (fields[next]?.group !== fields[index].group || used.has(next) || !marks.has(next)) break;
        indices.push(next);
        at += matches[++i][0].length;
      }
      for (const key of indices) used.add(key);
      const shown = indices.map(key => marks.get(key).shown).join(""),
        span = document.createElement("span");
      span.dataset.officeField = String(groups.length);
      span.className = "work-office-inline";
      span.textContent = shown;
      fragment.append(span);
      groups.push({ indices, shown, format: marks.get(index).format });
    }
    fragment.append(document.createTextNode(value.slice(at)));
    node.parentNode.replaceChild(fragment, node);
  }
  // 预览可能裁掉宽表的列或长表的行。不能把缺了一部分字段的预览当成完整编辑面。
  if (used.size !== fields.length) throw Error(t("可编辑内容超出预览范围，请使用本机程序"));
  if (template.innerHTML.includes(prefix)) throw Error(t("此文档没有可安全编辑的内容"));
  return { html: template.innerHTML, groups };
}
function officeInlineValues(indices, original, value) {
  if (indices.map(i => original[i]).join("") === value) return indices.map(i => original[i]);
  const chars = Array.from(String(value));
  let at = 0;
  return indices.map((index, i) => {
    const end = i === indices.length - 1 ? chars.length : Math.min(chars.length, at + Array.from(String(original[index])).length),
      text = chars.slice(at, end).join("");
    at = end;
    return text;
  });
}
