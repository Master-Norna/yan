// 工作区：独立树、页签、预览、搜索、命令区与浏览器切换。
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { officeZipFixture } from "./helpers/office-zip.mjs";
import { createRequire } from "node:module";
const { readOffice } = createRequire(import.meta.url)("../server/work/office.js");
import { connect, check, sleep, PAGE, ARCHIVE, TMP } from "./lib.mjs";
const { send, evalJs, waitFor, close } = await connect();
// 工作区的实情（页面脚本包在闭包里读不到变量，只好看 DOM）：断言不过时一并写出来，省得再猜
const workState = () =>
  evalJs(
    `JSON.stringify({ crumbs: document.querySelector("#workCrumbs")?.textContent || "", rows: [...document.querySelectorAll("#workStrips .work-row strong")].map(el => el.textContent), said: document.querySelector("#workStrips").textContent.trim().slice(0, 90), hidden: document.querySelector("#stageWork").classList.contains("hidden") })`
  );

const dirNamed = name =>
    `[...document.querySelectorAll("#workStrips [data-work-dir]")].find(el => el.querySelector("strong")?.textContent === ${JSON.stringify(name)})`,
  openDir = name => evalJs(`${dirNamed(name)}.click(); true`),
  waitDir = name => waitFor(`!!${dirNamed(name)}`);

const ROOT = `${ARCHIVE}/工作区`,
  HOME_SETTINGS = {
    version: 5,
    settings: { name: "测", theme: "light", inkMotion: "off", activeProfileId: "p1", autoTitle: false, mcpServers: {} },
    profiles: [
      {
        id: "p1",
        source: "custom",
        name: "假模型",
        model: "fake",
        baseUrl: "http://127.0.0.1:8798/v1",
        apiKey: "k",
        temperature: 0.7,
        quota: "",
        usedTokens: 0
      }
    ],
    conversations: [],
    library: [],
    drafts: {}
  };
mkdirSync(`${ROOT}/子夹`, { recursive: true });
mkdirSync(`${ROOT}/空夹`, { recursive: true });
writeFileSync(`${ROOT}/笔记.md`, "# 笔记\n\n工作区里的这一份。\n");
writeFileSync(`${ROOT}/引用.md`, "# 引用\n\n[去另一份](一页.txt)\n");
// 引用的写法与页签只差大小写：Windows 上是同一份（判据走工作区路径键，不认字面）
writeFileSync(`${ROOT}/自引.md`, "# 自引\n\n[看自己](自引.MD)\n");
// 工作根之外的一份：预览取件不限根，编辑却只认工作根（/api/work/read 的 roam:false）
writeFileSync(`${TMP}/根外.md`, "# 根外\n\n工作根之外的那一份。\n");
writeFileSync(`${ROOT}/外引.md`, "# 外引\n\n[去根外](../../../根外.md)\n");
writeFileSync(`${ROOT}/一页.txt`, "只有一页字。\n");
writeFileSync(`${ROOT}/.gitattributes`, "* text=auto eol=lf\n");
writeFileSync(`${ROOT}/CustomConfig`, "alpha=1\n");
writeFileSync(`${ROOT}/文档编辑.md`, "# 标题\n\n第一段说明。\n\n| 列名 | 数值 |\n| --- | --- |\n| 甲 | 10 |\n");
writeFileSync(`${ROOT}/重复定义.md`, "[a]: /url\n[a]: /url2\n\n# 原标题\n");
writeFileSync(`${ROOT}/数据表.csv`, '"品名",数量,备注\n藜麦,2,"原备注"\n燕麦,5,普通\n换行,1,"hello\n"\n');
// 列数不齐的 CSV：表格画面会把短行补齐到等宽，但那只是画面的事，写回时不能长出尾部的空列
writeFileSync(`${ROOT}/不等宽.csv`, "品名,数量,备注\n香蕉,2\n苹果,1,\n");
writeFileSync(`${ROOT}/空记录.csv`, "姓名,备注\n甲\n乙,保留\n");
writeFileSync(`${ROOT}/空行.csv`, "h\nA\n\nB\n\n");
writeFileSync(`${ROOT}/空记录.tsv`, "姓名\t备注\n甲\n乙\t保留\n");
// 冲突用：编辑期间由外部改这份原件
writeFileSync(`${ROOT}/冲突.csv`, "甲,乙\n1,2\n");
// 在别的页签上点它的保存朱点：冲突的这份不是当前页签，对照页也得出得来
writeFileSync(`${ROOT}/旁签.csv`, "甲,乙\n1,2\n");
// 编辑期间原件被外面删掉：保存回的是「原件已不在」，不是「被改过」
writeFileSync(`${ROOT}/删掉.txt`, "要留住的字。\n");
writeFileSync(
  `${ROOT}/笔记本.ipynb`,
  JSON.stringify(
    {
      cells: [
        { cell_type: "markdown", metadata: {}, source: ["# 说明\n"] },
        {
          cell_type: "code",
          execution_count: 1,
          metadata: {},
          outputs: [{ output_type: "stream", name: "stdout", text: ["ok\n"] }],
          source: ["print(1)\n"]
        }
      ],
      metadata: { language_info: { name: "python" } },
      nbformat: 4,
      nbformat_minor: 5
    },
    null,
    2
  ) + "\n"
);
// 元数据里有个超出 JS 精确表示范围的大整数：整份 parse 再 stringify 会把它改写
writeFileSync(
  `${ROOT}/大数.ipynb`,
  `{\n  "cells": [{"cell_type": "markdown", "metadata": {}, "source": ["# 大数\\n"]}],\n  "metadata": {"big": 9007199254740993},\n  "nbformat": 4,\n  "nbformat_minor": 5\n}\n`
);
writeFileSync(`${ROOT}/子夹/深.md`, "# 深一层\n");
// 言的运行数据（目录记忆、图）落在 .yan/：工作区照列，想读的时候点开就是，不必另开一条路
mkdirSync(`${ROOT}/.yan`, { recursive: true });
writeFileSync(`${ROOT}/.yan/记忆.md`, "# 记忆\n\n这一条要看得见。\n");

const wordNS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const sheetNS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const wordPart = `<w:document xmlns:w="${wordNS}"><w:body><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>原</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>文字</w:t></w:r></w:p></w:body></w:document>`;
const sheetPart = `<worksheet xmlns="${sheetNS}"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>0</v></c><c r="C1"><f>1+1</f><v>2</v></c><c r="D1"><v>10</v></c></row></sheetData></worksheet>`;
const sharedPart = '<sst xmlns="' + sheetNS + '" count="2" uniqueCount="1"><si><t>共享原值</t></si></sst>';
writeFileSync(ROOT + "/编辑.docx", officeZipFixture({ "word/document.xml": wordPart, "word/styles.xml": "<styles/>" }));
writeFileSync(ROOT + "/编辑.xlsx", officeZipFixture({ "xl/worksheets/sheet1.xml": sheetPart, "xl/sharedStrings.xml": sharedPart }));
// ODF 的空白要靠 text:s 表示（ODF 1.3 §6.1.2–6.1.3）：首尾与连续空格直接写成文字会被折叠。
const widePart = `<worksheet xmlns="${sheetNS}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>左侧可编辑</t></is></c><c r="AO1" t="inlineStr"><is><t>第 41 列也可编辑</t></is></c></row></sheetData></worksheet>`;
writeFileSync(ROOT + "/宽表.xlsx", officeZipFixture({ "xl/worksheets/sheet1.xml": widePart }));

const boundPart = `<w:document xmlns:w="${wordNS}"><w:body><w:p><w:r><w:t>左侧</w:t></w:r><w:bookmarkStart w:id="1" w:name="keep"/><w:r><w:t>书签内</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p><w:p><w:r><w:t>前文</w:t></w:r><w:commentRangeStart w:id="2"/><w:r><w:t>批注内</w:t></w:r><w:commentRangeEnd w:id="2"/></w:p></w:body></w:document>`;
writeFileSync(ROOT + "/锚点.docx", officeZipFixture({ "word/document.xml": boundPart }));
writeFileSync(
  ROOT + "/具名表.xlsx",
  officeZipFixture({
    "xl/worksheets/Revenue.xml": `<worksheet xmlns="${sheetNS}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>具名部件中的格</t></is></c></row></sheetData></worksheet>`,
    "xl/workbook.xml": `<workbook xmlns="${sheetNS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="收入" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/Revenue.xml"/></Relationships>`
  })
);

// 和其它工作区夹具一起写，放在首次 Page.navigate 之前。
const percentBook = "格式输入.xlsx",
  percentSheet = "xl/worksheets/sheet2.xml";
const percentSheetXml = cell => `<worksheet xmlns="${sheetNS}"><sheetData><row r="1">${cell}</row></sheetData></worksheet>`;
writeFileSync(
  `${ROOT}/${percentBook}`,
  officeZipFixture({
    "xl/worksheets/sheet1.xml": percentSheetXml('<c r="A1"><v>1</v></c>'),
    [percentSheet]: percentSheetXml('<c r="A1" s="1"><v>0.125</v></c>'),
    "xl/styles.xml": `<styleSheet xmlns="${sheetNS}"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="10"/></cellXfs></styleSheet>`
  })
);

const odtNS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const odtPart =
  `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${odtNS}><office:body><office:text>` +
  `<text:p>Alpha Beta</text:p>` +
  `<text:p><text:s text:c="2"/>Alpha<text:s text:c="3"/>Beta<text:s text:c="2"/></text:p>` +
  `</office:text></office:body></office:document-content>`;
const odsPart =
  `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${odtNS} xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:body><office:spreadsheet>` +
  `<table:table table:name="普通"><table:table-row><table:table-cell office:value-type="string"><text:p>普通值</text:p></table:table-cell></table:table-row></table:table>` +
  `<table:table table:name="矩阵"><table:table-row>` +
  `<table:table-cell table:formula="of:=SUM([.A2:.B2])" table:number-matrix-columns-spanned="2" table:number-matrix-rows-spanned="1" office:value-type="float" office:value="2"><text:p>2</text:p></table:table-cell>` +
  `<table:table-cell office:value-type="float" office:value="2"><text:p>2</text:p></table:table-cell>` +
  `</table:table-row></table:table>` +
  `</office:spreadsheet></office:body></office:document-content>`;
writeFileSync(ROOT + "/保真.odt", officeZipFixture({ "content.xml": odtPart }));
writeFileSync(ROOT + "/矩阵.ods", officeZipFixture({ "content.xml": odsPart }));

await send("Page.navigate", { url: `${PAGE}preview.html` });
await sleep(400);
await evalJs(`localStorage.setItem("yan-chat-v1", ${JSON.stringify(JSON.stringify(HOME_SETTINGS))}); true`);
await send("Page.navigate", { url: PAGE });
await evalJs(
  `window.__yanExceptions = []; window.addEventListener("error", e => window.__yanExceptions.push(String(e.error || e.message))); window.addEventListener("unhandledrejection", e => window.__yanExceptions.push(String(e.reason))); true`
);

// 没有浏览器也能打开游目。
await waitFor(`!document.querySelector("#stagePin").classList.contains("hidden")`);
await evalJs(`document.querySelector("#stagePin").click(); document.querySelector("#stageWorkBtn").click(); true`);
await waitDir("工作区");
check("言模式默认打开卷宗", await evalJs(`document.querySelector("#workCrumbs .here")?.textContent === "卷宗"`));
check("工作区入口在网页签左边", await evalJs(`document.querySelector("#stageWorkBtn").nextElementSibling.id === "stageTabs"`));
await openDir("工作区");
await waitDir("子夹");
check("展开子目录保留父级", await evalJs(`!!${dirNamed("工作区")} && ${dirNamed("工作区")}.getAttribute("aria-expanded") === "true"`));
await openDir("子夹");
await waitFor(`!!document.querySelector('[data-work-file$="/深.md"]')`);
const childText = await evalJs(`${dirNamed("子夹")}.nextElementSibling.textContent.trim()`);
check("非空子目录加载完只留文件行，不残留加载提示", childText === "深.md", childText);
check(
  "父级文件与子级文件同时可见",
  await evalJs(`!!document.querySelector('[data-work-file$="/深.md"]') && !!document.querySelector('[data-work-file$="/笔记.md"]')`)
);
await openDir("空夹");
await waitFor(`document.querySelector("#workStrips").textContent.includes("此层尚空")`);
// .yan 不是被藏起来的运行数据：目录记忆与图要点得开
await openDir(".yan");
await waitFor(`!!document.querySelector('[data-work-file$="/.yan/记忆.md"]')`);
await evalJs(`document.querySelector('[data-work-file$="/.yan/记忆.md"]')?.click(); true`);
await waitFor(`document.querySelector("#fileViewerStage")?.textContent.includes("这一条要看得见")`, 8000);
check(".yan 与里面的目录记忆在工作区里看得见、点得开", true);
// 开着动效快速反向：末态仍以树的实际状态为准。
await evalJs(`document.documentElement.dataset.inkMotion = "on"; true`);
await evalJs(`${dirNamed("子夹")}.click(); ${dirNamed("子夹")}.click(); true`);
await waitFor(`!!document.querySelector('[data-work-file$="/深.md"]')`);
await waitFor(`${dirNamed("子夹")}.parentElement.getAnimations().length === 0`);
check("连续开合后文件仍可见", await evalJs(`${dirNamed("子夹")}.getAttribute("aria-expanded") === "true"`));
await evalJs(`document.documentElement.dataset.inkMotion = "off"; true`);
await evalJs(`document.querySelector('[data-work-file$="/笔记.md"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "笔记"`);
check(
  "文件只在内容区打开，目录仍可用",
  await evalJs(
    `(() => { const v=document.querySelector("#fileViewer"), p=document.querySelector("#workContent"), tree=document.querySelector(".work-explorer"), r=v.getBoundingClientRect(), q=p.getBoundingClientRect(); return v.parentElement===p && v.getAttribute("aria-modal")==="false" && Math.abs(r.width-q.width)<2 && r.left>=tree.getBoundingClientRect().right && tree.clientWidth>0 && document.querySelector("#stageBrowser").classList.contains("hidden"); })()`
  )
);
await evalJs(`document.querySelector('[data-work-raw="true"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage pre")?.textContent.includes("# 笔记")`);
await evalJs(`document.querySelector('[data-work-raw="false"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "笔记"`);
await evalJs(`document.querySelector('[data-work-file$="/一页.txt"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage pre")?.textContent.includes("只有一页字")`);
check(
  "单击浏览只留一张临时页签",
  await evalJs(`document.querySelectorAll("#workTabs .work-tab").length === 1 && !!document.querySelector("#workTabs .work-tab-preview")`)
);
await evalJs(`document.querySelector('[data-work-file$="/笔记.md"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "笔记"`);
// 文档里的引用：点开仍在工作区里换一份看；退出这一份回到页签那份，不连页签一起关掉。
await evalJs(`document.querySelector('[data-work-file$="/引用.md"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "引用"`);
await evalJs(`document.querySelector('#fileViewerStage a[data-file="一页.txt"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage pre")?.textContent.includes("只有一页字")`);
check(
  "文档里的引用仍在工作区里打开，不跑成整页浮层",
  await evalJs(
    `document.querySelector("#fileViewer").parentElement.id === "workContent" && document.querySelector("#fileViewer").classList.contains("in-stage")`
  )
);
check("点引用看别件不换页签", await evalJs(`document.querySelectorAll("#workTabs [data-work-tab]").length === 1`));
check(
  "借看别件时工具条不拿原页签的控件冒充它",
  await evalJs(
    `!document.querySelector("#stageWork [data-work-edit]") && !!document.querySelector("#stageWork [data-work-edit-borrowed]") && !document.querySelector("#stageWork [data-work-raw]")`
  ),
  await evalJs(`document.querySelector("#stageWork").innerHTML.slice(0, 240)`)
);
check("点引用后焦点落在预览台，Esc 收得住", await evalJs(`document.activeElement.id === "fileViewerStage"`));
for (const type of ["keyDown", "keyUp"])
  await send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "引用"`);
check(
  "Esc 退出引用回到原文档，页签仍开着",
  await evalJs(
    `document.querySelectorAll("#workTabs [data-work-tab]").length === 1 && document.querySelector("#fileViewer").classList.contains("in-stage") && !document.querySelector("#fileViewer").classList.contains("hidden")`
  )
);
// 顶栏的 × 同样先回页签那份
await evalJs(`document.querySelector('#fileViewerStage a[data-file="一页.txt"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage pre")?.textContent.includes("只有一页字")`);
await evalJs(`document.querySelector("#fileViewerClose").click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "引用"`);
check("× 退出引用也回到原文档", await evalJs(`document.querySelectorAll("#workTabs [data-work-tab]").length === 1`));
// 借看时点编辑：显式把这一份开成页签再进编辑（此后多一张页签，后面的断言不再数页签）
await evalJs(`document.querySelector('#fileViewerStage a[data-file="一页.txt"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage pre")?.textContent.includes("只有一页字")`);
await evalJs(`document.querySelector("#stageWork [data-work-edit-borrowed]").click(); true`);
await waitFor(`!!document.querySelector("#fileViewerStage .work-file-editor")`, 8000);
check(
  "借看时点编辑：把这一份显式开成页签，编辑器里是它",
  await evalJs(
    `[...document.querySelectorAll("#workTabs [data-work-tab]")].some(tab => tab.title.split(" · ")[0].endsWith("/一页.txt")) && document.querySelector("#fileViewerStage .work-file-editor")?.value.includes("只有一页字")`
  )
);
await evalJs(`document.querySelector("#stageWork [data-work-edit]").click(); true`);
await waitFor(`!document.querySelector("#fileViewerStage .work-file-editor")`, 8000);
// 借看编辑的回包迟到、期间切到另一份：不能对当时的活动页签进编辑
await evalJs(`document.querySelector('#workTabs [data-work-tab="0"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "引用"`);
await evalJs(`document.querySelector('#fileViewerStage a[data-file="一页.txt"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage pre")?.textContent.includes("只有一页字")`);
await waitFor(`!!document.querySelector("#stageWork [data-work-edit-borrowed]")`);
await evalJs(`(() => {
  document.querySelector("#stageWork [data-work-edit-borrowed]").click();
  document.querySelector('#workTabs [data-work-tab="0"]').click();
  return true;
})()`);
// 两个预览回包前后脚到，等它们都落定再看有没有误进编辑
await sleep(2500);
check(
  "借看编辑的回包迟到、期间切走：不进入另一份的编辑器",
  await evalJs(
    `!document.querySelector("#fileViewerStage .work-file-editor, #fileViewerStage .work-md-editor, #fileViewerStage .work-table-editor") && document.querySelector("#workTabs .work-tab.on")?.textContent.includes("引用.md")`
  ),
  await evalJs(`document.querySelector("#fileViewerStage").innerHTML.slice(0, 300)`)
);
// 引用的写法与页签只差大小写：Windows 上是同一份，不算借看——工具条照给页签的「览 / 源」。
// macOS 的大小写是两个名字，这条探不到（点了会「找不到」），只在 Windows 上验。
if (process.platform === "win32") {
  await evalJs(`document.querySelector('[data-work-file$="/自引.md"]').click(); true`);
  await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "自引"`);
  // 同一份重开时标题不变：认节点换过（预览台整块重画），别拿文字相等当已换
  await evalJs(
    `window.__oldTitleNode = document.querySelector("#fileViewerStage h1"); document.querySelector('#fileViewerStage a[data-file="自引.MD"]').click(); true`
  );
  await waitFor(
    `!!document.querySelector("#fileViewerStage h1") && document.querySelector("#fileViewerStage h1") !== window.__oldTitleNode`
  );
  check(
    "引用只差大小写时认作页签那一份，不冒充借看",
    await evalJs(
      `!document.querySelector("#stageWork [data-work-edit-borrowed]") && !!document.querySelector("#stageWork [data-work-raw]")`
    ),
    await evalJs(`document.querySelector("#stageWork").innerHTML.slice(0, 240)`)
  );
}
// 借看的是工作根之外的一份：预览照旧看得见（取件不限根），编辑入口却不能挂——
// 编辑走 /api/work/read 的 roam:false，必然报「路径越出了工作目录」，只留下一张能看不能改的页签
await evalJs(`document.querySelector('[data-work-file$="/外引.md"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "外引"`);
await evalJs(`document.querySelector('#fileViewerStage a[data-file="根外.md"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "根外"`);
check(
  "借看工作根之外的一份：预览照看，不挂编辑入口",
  await evalJs(`!document.querySelector("#stageWork [data-work-edit-borrowed]") && !document.querySelector("#stageWork [data-work-edit]")`),
  await evalJs(
    `JSON.stringify({ btns: [...document.querySelectorAll("#stageWork [data-work-edit], #stageWork [data-work-edit-borrowed]")].map(b => b.dataset.workEditBorrowed === "" ? "borrowed" : "tab"), parent: document.querySelector("#fileViewer")?.parentElement?.id })`
  )
);
// 根内的借看不受影响：同一段路仍旧给铅笔
await evalJs(`document.querySelector('[data-work-file$="/引用.md"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "引用"`);
await evalJs(`document.querySelector('#fileViewerStage a[data-file="一页.txt"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage pre")?.textContent.includes("只有一页字")`);
check(
  "根内借看仍挂编辑入口",
  await evalJs(`!!document.querySelector("#stageWork [data-work-edit-borrowed]")`),
  await evalJs(`document.querySelector("#stageWork").innerHTML.slice(0, 240)`)
);
await evalJs(`document.querySelector('[data-work-file$="/笔记.md"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "笔记"`);
// 真实鼠标双击，确保单击不会重建目录行而吞掉 dblclick。
const point = await evalJs(
  `(() => { const r = document.querySelector('[data-work-file$="/笔记.md"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`
);
for (const clickCount of [1, 2]) {
  await send("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", buttons: 1, clickCount });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", buttons: 0, clickCount });
}
check("双击固定临时页签", await evalJs(`!document.querySelector("#workTabs .work-tab-preview")`));
await evalJs(`document.querySelector('[data-work-file$="/一页.txt"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage pre")?.textContent.includes("只有一页字")`);
check("文件页签同时保留", await evalJs(`document.querySelectorAll("#workTabs [data-work-tab]").length===2`));
await evalJs(`document.querySelector('#workTabs [data-work-tab="0"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "笔记"`);
await evalJs(`document.querySelector("#stageWorkBtn").click(); true`);
await waitFor(`document.querySelector("#stageWork").classList.contains("hidden")`);
await evalJs(`document.querySelector("#stageWorkBtn").click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "笔记"`);
check(
  "从浏览器回来保留文件页签和目录展开状态",
  await evalJs(
    `document.querySelectorAll("#workTabs [data-work-tab]").length===2 && !!document.querySelector('[data-work-file$="/深.md"]')`
  )
);
await evalJs(`document.documentElement.dataset.inkMotion = "on"; document.querySelector('[data-work-mode="list"]').click(); true`);
await waitFor(`document.querySelector(".work-explorer").clientWidth === 0`);
check(
  "目录栏可折叠，文件仍在",
  await evalJs(
    `document.querySelector(".work-explorer").clientWidth===0 && !document.querySelector("[data-work-mode][aria-pressed=true]") && !!document.querySelector("#fileViewerStage h1")`
  )
);
await evalJs(`document.querySelector('[data-work-mode="list"]').click(); true`);
await waitFor(`document.querySelector(".work-explorer").getAnimations().length === 0`);
await evalJs(`document.querySelector('.work-rail [data-work-terminal]').click(); true`);
await waitFor(
  `document.querySelector("#workTerminal").clientHeight > 100 && document.querySelector("#workTerminal").getAnimations().length === 0`
);
check(
  "终端在内容区下方，目录常驻",
  await evalJs(
    `document.querySelector("#workTerminal").clientHeight>0 && document.querySelector(".work-explorer").clientWidth>0 && document.querySelector("#workContent").getBoundingClientRect().bottom<=document.querySelector("#workTerminal").getBoundingClientRect().top+1`
  )
);
check(
  "初始输入跟在输出后，不贴终端底部",
  await evalJs(
    `document.querySelector("#workCommand").getBoundingClientRect().top - document.querySelector("#workTerminalBody").getBoundingClientRect().top < 25`
  )
);
await evalJs(
  `(() => {const f=document.querySelector("#workCommand"); f.querySelector("input").value="echo yan-terminal-probe"; f.requestSubmit(); return true;})()`
);
await waitFor(
  `document.querySelector("#workTerminalOutput").textContent.includes("yan-terminal-probe") && !document.querySelector("#workCommand input").readOnly`,
  20000
);
check("终端能执行并接收命令输出", await evalJs(`document.querySelector("#workTerminalOutput").textContent.includes("退出码：0")`));
await evalJs(`document.querySelector("[data-work-terminal-wide]").click(); true`);
await waitFor(`document.querySelector("#workContent").clientHeight === 0`);
check(
  "终端展开不隐藏资源树",
  await evalJs(`document.querySelector("#workContent").clientHeight===0 && document.querySelector(".work-explorer").clientWidth>0`)
);
await evalJs(`document.querySelector("[data-work-terminal-wide]").click(); document.querySelector("[data-work-clear]").click(); true`);
check(
  "清屏不清除工作区文件",
  await evalJs(`!document.querySelector("#workTerminalOutput").textContent && !!document.querySelector("#fileViewerStage h1")`)
);
await evalJs(`document.querySelector('#workTerminal [data-work-terminal]').click(); true`);
await waitFor(`document.querySelector("#workTerminal").clientHeight === 0`);
await evalJs(`document.documentElement.dataset.inkMotion = "off"; true`);
await evalJs(
  `document.querySelector('[data-work-mode="search"]').click(); const f=document.querySelector("#workFind"); f.querySelector("input").value="只有一页字"; f.requestSubmit(); true`
);
await waitFor(`!!document.querySelector('#workStrips [data-work-file$="/一页.txt"]')`, 20000);
check("搜索面不显示选夹按钮", await evalJs(`getComputedStyle(document.querySelector(".work-bar [data-work-pick]")).display === "none"`));
check(
  "全文搜索保留已打开的文件",
  await evalJs(`document.querySelectorAll("#workTabs [data-work-tab]").length===2 && !!document.querySelector("#fileViewerStage h1")`)
);
await evalJs(`document.querySelector('[data-work-mode="changes"]').click(); true`);
await waitFor(`document.querySelector("#workStrips").textContent.includes("还没改过文件")`);
await evalJs(`document.querySelector('[data-work-mode="list"]').click(); true`);
await waitFor(`!!document.querySelector('[data-work-file$="/深.md"]')`);
check(
  "切换视图不重置目录树与文件",
  await evalJs(
    `document.querySelectorAll("#workTabs [data-work-tab]").length===2 && !!document.querySelector('[data-work-file$="/深.md"]')`
  )
);
check(
  "浏览器工具在工作区隐藏",
  await evalJs(`["#stageMenuBtn","#stagePen"].every(id=>getComputedStyle(document.querySelector(id)).display==="none")`)
);
await evalJs(`document.querySelector("#stageWorkBtn").click(); true`);

// 改动那一面：这一答改过的件，件图自己换色——石绿新建、泥金改、朱删（盘上已经没有的那件）
writeFileSync(`${ROOT}/新建.md`, "# 新建\n");
writeFileSync(`${ROOT}/.gitignore`, "dist\n");
await fetch(`${PAGE}api/chats/save`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    savedAt: Date.now(),
    conversation: {
      id: "work-changes",
      title: "工作区改动",
      createdAt: "2026-11-27",
      updatedAt: new Date().toISOString(),
      workdir: ROOT,
      forks: [],
      threads: [],
      messages: [
        { id: "previous-user", role: "user", content: "之前的一答。", timestamp: "2026-11-27" },
        {
          id: "previous-answer",
          role: "assistant",
          content: "之前改过。",
          status: "complete",
          timestamp: "2026-11-27",
          steps: [
            { id: "old", name: "write_file", status: "done", arguments: "{}", change: { path: `${ROOT}/历史.md`, added: 1, removed: 0 } }
          ]
        },
        { id: "u", role: "user", content: "改一改这三件。", timestamp: "2026-11-27" },
        {
          id: "a",
          role: "assistant",
          content: "改好了。",
          status: "complete",
          work: true,
          timestamp: "2026-11-27",
          steps: [
            {
              id: "c1",
              name: "write_file",
              arguments: JSON.stringify({ path: "新建.md", content: "# 新建\n" }),
              status: "done",
              at: 1,
              title: "新建.md",
              root: ROOT,
              result: "已写入",
              change: { path: "新建.md", added: 3, removed: 0, created: true }
            },
            {
              id: "c2",
              name: "edit_file",
              arguments: JSON.stringify({ path: ".gitignore", old: "dist\n", new: "dist\nbuild\n" }),
              status: "done",
              at: 2,
              title: ".gitignore",
              result: "已修改",
              change: { path: `${ROOT}/.gitignore`, added: 2, removed: 1 }
            },
            {
              id: "c3",
              name: "write_file",
              arguments: "{}",
              status: "done",
              at: 3,
              title: "旧件.md",
              result: "已写入",
              change: { path: `${ROOT}/旧件.md`, added: 5, removed: 0 }
            }
          ]
        }
      ]
    }
  })
});
await send("Page.navigate", { url: PAGE });
await evalJs(
  `window.__yanExceptions = []; window.addEventListener("error", e => window.__yanExceptions.push(String(e.error || e.message))); window.addEventListener("unhandledrejection", e => window.__yanExceptions.push(String(e.reason))); true`
);
await waitFor(`!!document.querySelector('[data-conversation="work-changes"]')`, 10000).catch(() => {});
await evalJs(`document.querySelector('[data-conversation="work-changes"] .history-open').click(); true`);
await waitFor(`__yanState().conversations.length === 1`, 8000).catch(() => {});
await evalJs(`document.querySelector("#stagePin").click(); true`);
await sleep(300);
await evalJs(`document.querySelector("#stageWorkBtn").click(); true`);
await waitFor(`document.querySelector("#workCrumbs .here")?.title === ${JSON.stringify(ROOT)}`, 8000).catch(() => {});
check("对话已绑目录时跟随它，而不是卷宗", await evalJs(`document.querySelector("#workCrumbs .here")?.title === ${JSON.stringify(ROOT)}`));
await waitDir("空夹");
await openDir("空夹");
await evalJs(`document.querySelector('#stageWork [data-work-mode="changes"]').click(); true`);
await waitFor(`document.querySelectorAll("#workStrips .work-row").length === 3`, 8000).catch(() => {});
const states = await evalJs(`[...document.querySelectorAll("#workStrips .fi[data-state]")].map(el => el.dataset.state).sort()`);
check(
  "改动那一面：三件各按新建 / 修改 / 当前缺件上色",
  JSON.stringify(states) === JSON.stringify(["add", "missing", "mod"]),
  `${JSON.stringify(states)} · ${await workState()}`
);
check(
  "当前缺件有明确提示，不冒充本答删除",
  await evalJs(
    `(() => { const row = document.querySelector('#workStrips [data-work-file$="/旧件.md"]'); return row?.querySelector('.fi')?.dataset.state === "missing" && row.textContent.includes("当前不存在"); })()`
  )
);
check(
  "改动沿用件图着色，无额外条首色线",
  await evalJs(
    `new Set([...document.querySelectorAll('#workStrips .fi[data-state]')].map(el => getComputedStyle(el).getPropertyValue('--fc').trim())).size === 3 && !document.querySelector('#workStrips [data-change]')`
  )
);
check(
  "改动那一面不堆叠增删改文字或行数",
  await evalJs(
    `!/[+−]\\d/.test(document.querySelector("#workStrips").textContent) && !/增|删 |改 /.test(document.querySelector("#workStrips").textContent)`
  )
);
await evalJs(
  `[...document.querySelectorAll("#workStrips [data-work-file]")].find(el => el.dataset.workFile.endsWith("/新建.md")).click(); true`
);
await waitFor(
  `!document.querySelector("#fileViewer").classList.contains("hidden") && /这一答的改动/.test(document.querySelector("#fileViewerName").textContent)`
);
check(
  "改动里的相对路也能看这一答的改动，不是打开原件",
  await evalJs(
    `/这一答的改动/.test(document.querySelector("#fileViewerName").textContent) && !!document.querySelector("#fileViewerStage .split-diff") && document.querySelector("#fileViewerStage .work-diff-head").children.length===2 && document.querySelector("#fileViewer").classList.contains("in-stage")`
  )
);
await evalJs(`document.querySelector("#fileViewerClose").click(); true`);
await waitFor(`document.querySelector("#fileViewer").classList.contains("hidden")`);
await evalJs(`document.querySelector('#stageWork [data-work-mode="list"]').click(); true`);
await waitFor(`!!document.querySelector('#workStrips [data-work-dir$="/空夹"]')`);
check(
  "切回目录保留空夹展开状态",
  await evalJs(`document.querySelector('#workStrips [data-work-dir$="/空夹"]')?.getAttribute("aria-expanded")==="true"`)
);

const officeOpen = async name => {
  await evalJs("document.querySelector(" + JSON.stringify('[data-work-file$="/' + name + '"]') + ").click(); true");
  await waitFor('!!document.querySelector("[data-work-edit]")');
  await evalJs('document.querySelector("[data-work-edit]").click(); true');
  await waitFor('!!document.querySelector("[data-office-field][contenteditable]")');
  check(
    "Office 原地编辑沿用文档预览，不另列输入框",
    await evalJs(
      '!!document.querySelector("#fileViewerStage .file-viewer-text [data-office-field]") && !document.querySelector(".work-office-editor")'
    )
  );
};
const officeSet = async (index, value) => {
  await evalJs(
    `(() => {const el=document.querySelectorAll("[data-office-field]")[${index}]; el.focus(); el.textContent=${JSON.stringify(value)}; el.dispatchEvent(new Event("input",{bubbles:true})); return true;})()`
  );
};
const officeSave = async () => {
  check("未保存有圆点", await evalJs('!!document.querySelector(".work-tab.on .work-dirty-dot")'));
  await evalJs(
    'document.querySelector("[data-office-field]").dispatchEvent(new KeyboardEvent("keydown",{key:"s",ctrlKey:true,bubbles:true,cancelable:true})); true'
  );
  await waitFor('!document.querySelector(".work-tab.on .work-dirty-dot")');
};
await officeOpen("编辑.docx");
check(
  "同样式 Word run 连成一个编辑面",
  await evalJs(
    'document.querySelectorAll("[data-office-field]").length === 1 && document.querySelector("strong [data-office-field]")?.textContent === "原文字"'
  )
);
await officeSet(0, "改后的文字 & < >");
await officeSave();
const word = readOffice("编辑.docx", readFileSync(ROOT + "/编辑.docx"))["word/document.xml"];
check("Word 原地修改并保留加粗属性", /改<\/w:t>[\s\S]*?后的文字 &amp; &lt; (?:&gt;|>)/.test(word) && /<w:b(?:\s|\/|>)/.test(word));
await evalJs('document.querySelector("[data-work-edit]").click(); true');
await waitFor(
  '!document.querySelector("[data-office-field]") && document.querySelector("#fileViewerStage strong")?.textContent === "改后的文字 & < >"'
);
await officeOpen("编辑.xlsx");
check(
  "公式单元格仍在表里但不可编辑",
  await evalJs(
    'document.querySelectorAll("[data-office-field]").length === 3 && document.querySelector(".viewer-sheet th:nth-child(3)")?.textContent === "2" && !document.querySelector(".viewer-sheet th:nth-child(3) [contenteditable]")'
  )
);
await officeSet(0, "独立新值");
await officeSet(2, "42");
await officeSave();
const book = readOffice("编辑.xlsx", readFileSync(ROOT + "/编辑.xlsx"));
check(
  "Excel 独立字符串与数字保存，不改共享索引、公式",
  book["xl/worksheets/sheet1.xml"].includes("独立新值") &&
    book["xl/worksheets/sheet1.xml"].includes('<c r="B1" t="s"><v>0</v></c>') &&
    book["xl/worksheets/sheet1.xml"].includes("<f>1+1</f>") &&
    book["xl/worksheets/sheet1.xml"].includes("<v>42</v>") &&
    book["xl/sharedStrings.xml"].includes("共享原值")
);
await officeSet(0, "共享原值");
await officeSave();
const restored = readOffice("编辑.xlsx", readFileSync(ROOT + "/编辑.xlsx"));
check("同一编辑态再次保存及回改有效", restored["xl/worksheets/sheet1.xml"].includes('<c r="A1" t="s"><v>0</v></c>'));

// ODT：读取 text:s 表示的首尾与连续空格；保存时同一串字必须仍编成 text:s（裸写会被合规读取折叠）。
await officeOpen("保真.odt");
check(
  "ODT 段落读得出 text:s 里的首尾与连续空格",
  await evalJs(
    `document.querySelectorAll("[data-office-field]").length === 2 && (document.querySelectorAll("[data-office-field]")[1].focus(), document.querySelectorAll("[data-office-field]")[1].textContent === "  Alpha   Beta  ")`
  )
);
await officeSet(0, "  Alpha   Beta  ");
await officeSave();
const odt = readOffice("保真.odt", readFileSync(ROOT + "/保真.odt"))["content.xml"];
check(
  "ODT 保存把首尾与连续空格编成 text:s，不留裸写",
  odt.includes("text:s") && !/Alpha {2,}Beta/.test(odt) && !/<text:p> +Alpha/.test(odt),
  odt.slice(0, 400)
);
await evalJs('document.querySelector("[data-work-edit]").click(); true');
await officeOpen("保真.odt");
check(
  "ODT 存回后再打开仍是同一串空格",
  await evalJs(
    `(document.querySelectorAll("[data-office-field]")[0].focus(), document.querySelectorAll("[data-office-field]")[0].textContent === "  Alpha   Beta  ")`
  )
);
await evalJs('document.querySelector("[data-work-edit]").click(); true');

// ODS：矩阵公式的结果格没有 table:formula，却也是公式的一部分；整张表不开放，普通表照常可改。
await officeOpen("矩阵.ods");
check(
  "含矩阵公式的表不进入编辑列表",
  await evalJs(
    `document.querySelectorAll("[data-office-field]").length === 1 && document.querySelector("[data-office-field]").textContent === "普通值"`
  )
);
await officeSet(0, "改过的普通值");
await officeSave();
const ods = readOffice("矩阵.ods", readFileSync(ROOT + "/矩阵.ods"))["content.xml"];
check(
  "矩阵表原样留着，普通单元格照改",
  ods.includes("改过的普通值") &&
    ods.includes('table:number-matrix-columns-spanned="2"') &&
    ods.includes("of:=SUM([.A2:.B2])") &&
    /<table:table-cell[^>]*office:value="2"[^>]*><text:p>2<\/text:p>/.test(ods),
  ods.slice(0, 600)
);

// 预览省去右侧的安全格时，不能挂出看似完整、实际漏格的编辑态。
await evalJs(`document.querySelector('[data-work-file$="/宽表.xlsx"]').click(); true`);
await waitFor(
  `document.querySelector("#fileViewerName").textContent === "宽表.xlsx" && document.querySelector("#fileViewerStage .viewer-sheet")?.textContent.includes("左侧可编辑")`
);
await evalJs('document.querySelector("[data-work-edit]").click(); true');
await waitFor('document.querySelector("[data-office-field], #toast:not(.hidden)")');
check(
  "宽表有未映射的安全格时保持只读，并说明需用本机程序",
  await evalJs(`!document.querySelector("[data-office-field]") && document.querySelector("#toast").textContent.includes("超出预览范围")`)
);

await officeOpen("锚点.docx");
check("同样式 Word 文字不跨书签或批注边界合并", await evalJs(`document.querySelectorAll("[data-office-field]").length === 4`));
await officeSet(0, "新增左侧");
await officeSet(2, "新增前文");
await officeSave();
const anchored = readOffice("锚点.docx", readFileSync(ROOT + "/锚点.docx"))["word/document.xml"];
check(
  "保存后书签和批注仍覆盖原来的文字",
  /<w:bookmarkStart[^>]*\/><w:r><w:t>书签内<\/w:t><\/w:r><w:bookmarkEnd/.test(anchored) &&
    /<w:commentRangeStart[^>]*\/><w:r><w:t>批注内<\/w:t><\/w:r><w:commentRangeEnd/.test(anchored),
  anchored
);

await officeOpen("具名表.xlsx");
check(
  "工作簿按关系打开并编辑非 sheetN 文件名的表",
  await evalJs(
    `document.querySelector(".viewer-tabs .active")?.textContent === "收入" && document.querySelector("[data-office-field]").textContent === "具名部件中的格"`
  )
);
await officeSet(0, "收入更新");
await officeSave();
check(
  "具名部件写回原 XML 文件",
  readOffice("具名表.xlsx", readFileSync(ROOT + "/具名表.xlsx"))["xl/worksheets/Revenue.xml"].includes("收入更新")
);

// 放在 officeOpen / officeSave 定义之后。
{
  const mouseClick = async (selector, right = false) => {
    const point = await evalJs(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x: x + (${right} ? width - 2 : width / 2), y: y + height / 2 };
    })()`);
    await send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { ...point, type: "mouseReleased", button: "left", clickCount: 1 });
  };
  const keyPress = async (key, code, windowsVirtualKeyCode, modifiers = 0, text = "") => {
    const event = { key, code, windowsVirtualKeyCode, modifiers };
    await send("Input.dispatchKeyEvent", { ...event, type: text ? "keyDown" : "rawKeyDown", ...(text && { text }) });
    await send("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
  };
  const tab = '#fileViewerStage [data-viewer-tab="1"]',
    field = '#fileViewerStage [data-viewer-panel="1"] [data-office-field]';
  const fieldText = `document.querySelector(${JSON.stringify(field)})?.textContent`;
  await officeOpen(percentBook);
  await mouseClick(tab);
  check("百分比格未聚焦时显示格式值", await evalJs(`${fieldText} === "12.50%"`));
  // 点在未聚焦显示的右缘（换成原值后这里已超出文字）。
  await mouseClick(field, true);
  check("真点击百分比格露出原值", await evalJs(`${fieldText} === "0.125" && document.activeElement.matches(${JSON.stringify(field)})`));
  // 第一次点进格就直接敲数字，不手动修正选区、不派发合成 input。
  await keyPress("8", "Digit8", 56, 0, "8");
  const dirty = '!!document.querySelector(".work-tab.on .work-dirty-dot")';
  // 鼠标可在换过文本后再定位插入点；不把位置钉死在字符串末尾。
  const typed = await evalJs(fieldText),
    inserted = typed !== "0.125" && typed?.replace("8", "") === "0.125";
  check("首次点进百分比格后，真实按键立即改值并标脏", inserted && (await evalJs(dirty)), typed);
  await keyPress("s", "KeyS", 83, process.platform === "darwin" ? 4 : 2);
  await waitFor(`!(${dirty})`);
  const saved = readOffice(percentBook, readFileSync(`${ROOT}/${percentBook}`));
  check(
    "真实保存快捷键把百分比原值写回磁盘",
    inserted && saved[percentSheet].includes(`<c r="A1" s="1"><v>${typed}</v></c>`),
    saved[percentSheet]
  );

  await mouseClick("#stageWorkBtn");
  await waitFor('document.querySelector("#stageWork").classList.contains("hidden")');
  await mouseClick("#stageWorkBtn");
  await waitFor(`!document.querySelector("#stageWork").classList.contains("hidden") && !!document.querySelector(${JSON.stringify(field)})`);
  check(
    "切去浏览器再返回仍在第二张工作表",
    await evalJs(
      `document.querySelector(${JSON.stringify(tab)})?.classList.contains("active") && document.querySelector(${JSON.stringify(field)}).getClientRects().length > 0`
    )
  );
  await evalJs('document.querySelector("[data-work-edit]").click(); true');
  await waitFor('!document.querySelector("[data-office-field]")');
}

// 文本、Markdown、CSV 表格、Notebook 原生编辑：沿用同一张纸面，不掉回案面，也保持可预览与表格操作。
{
  await evalJs(`document.querySelector('[data-work-file$="/一页.txt"]').click(); true`);
  await waitFor(`document.querySelector("#fileViewerStage pre")?.textContent.includes("只有一页字")`);
  const previewPaperBg = await evalJs(`getComputedStyle(document.querySelector("#fileViewerStage .file-viewer-text")).backgroundColor`);
  await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .file-viewer-text .work-file-editor")`);
  const editPaperBg = await evalJs(`getComputedStyle(document.querySelector("#fileViewerStage .file-viewer-text")).backgroundColor`);
  check("纯文本点编辑后仍在 .file-viewer-text 纸面上，底色不变", previewPaperBg === editPaperBg, `${previewPaperBg} vs ${editPaperBg}`);
  await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
  await waitFor(`!document.querySelector("#fileViewerStage .work-file-editor")`);

  for (const name of [".gitattributes", "CustomConfig"]) {
    await evalJs(`document.querySelector('[data-work-file$="/${name}"]').click(); true`);
    await waitFor(`!!document.querySelector("#fileViewerStage .file-viewer-code") && !!document.querySelector("[data-work-edit]")`);
    await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
    await waitFor(`!!document.querySelector("#fileViewerStage .work-file-editor")`);
    check(`${name} 等嗅探为文本的文件也可编辑`, true);
    await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
    await waitFor(`!document.querySelector("#fileViewerStage .work-file-editor")`);
  }

  await evalJs(`document.querySelector('[data-work-file$="/文档编辑.md"]').click(); true`);
  await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "标题"`);
  const mdPreviewBg = await evalJs(`getComputedStyle(document.querySelector("#fileViewerStage .file-viewer-text")).backgroundColor`);
  await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-md-editor .work-md-block")`);
  const mdEditBg = await evalJs(`getComputedStyle(document.querySelector("#fileViewerStage .file-viewer-text")).backgroundColor`);
  check(
    "Markdown 点编辑沿用预览纸面，不跳回源码裸框",
    mdPreviewBg === mdEditBg && (await evalJs(`document.querySelector("#fileViewerStage h1")?.textContent === "标题"`))
  );
  await evalJs(
    `(() => { const p = [...document.querySelectorAll(".work-md-block")].find(el => el.dataset.mdType === "paragraph"); p.click(); return true; })()`
  );
  await waitFor(`!!document.querySelector(".work-md-inline")`);
  await evalJs(
    `(() => { const ta = document.querySelector(".work-md-inline"); ta.value = "改写后的段落。"; ta.dispatchEvent(new Event("input", { bubbles: true })); ta.blur(); return true; })()`
  );
  await waitFor(
    `!document.querySelector(".work-md-inline") && document.querySelector("#fileViewerStage").textContent.includes("改写后的段落")`
  );
  await evalJs(
    `(() => { const td = document.querySelector(".work-md-cell"); td.focus(); td.textContent = "新列"; td.dispatchEvent(new Event("input", { bubbles: true })); td.blur(); return true; })()`
  );
  check(
    "未存的改动挂在页签那粒点上，点它即存（工具条不再另立保存钮）",
    await evalJs(
      `(() => { const dot = document.querySelector(".work-tab.on .work-dirty-dot"); return !!dot && dot.tagName === "BUTTON" && !!dot.closest(".work-tab.on") && !document.querySelector("#workDocMode [data-work-save]"); })()`
    )
  );
  await evalJs(`document.querySelector('[data-work-raw="true"]').click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-file-editor")`);
  check(
    "Markdown 编辑态切源码保留未保存修改",
    await evalJs(`document.querySelector("#fileViewerStage .work-file-editor").value.includes("改写后的段落")`)
  );
  await evalJs(`document.querySelector("[data-work-save]").click(); true`);
  await waitFor(`!document.querySelector(".work-tab.on .work-dirty-dot")`);
  const mdSaved = readFileSync(`${ROOT}/文档编辑.md`, "utf8");
  check("Markdown 原地编辑与表格改动写回磁盘", mdSaved.includes("改写后的段落。") && mdSaved.includes("新列"), mdSaved);

  // 重复的链接定义会被 lexer 吞掉一条，被吞的那行仍占着原文：后面的块要按真实位置取，不能按 raw 长度累加
  await evalJs(`document.querySelector('[data-work-file$="/重复定义.md"]').click(); true`);
  await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "原标题"`);
  await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
  await waitFor(`!!document.querySelector('.work-md-block[data-md-type="heading"]')`);
  await evalJs(`document.querySelector('.work-md-block[data-md-type="heading"]').click(); true`);
  await waitFor(`!!document.querySelector(".work-md-inline")`);
  const mdHeadingDraft = await evalJs(`document.querySelector(".work-md-inline").value`);
  check("重复定义之后的标题按真实位置取到原文", mdHeadingDraft === "# 原标题", mdHeadingDraft);
  await evalJs(
    `(() => { const ta = document.querySelector(".work-md-inline"); ta.value = "# 改过的标题"; ta.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`
  );
  await evalJs(`document.querySelector("[data-work-save]").click(); true`);
  await waitFor(`!document.querySelector(".work-tab.on .work-dirty-dot")`);
  const mdDefs = readFileSync(`${ROOT}/重复定义.md`, "utf8");
  check("重复定义保持原样，只改到标题那一块", mdDefs === "[a]: /url\n[a]: /url2\n\n# 改过的标题\n", mdDefs);

  await evalJs(`document.querySelector('[data-work-file$="/数据表.csv"]').click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .file-viewer-table")`);
  await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-table-editor .work-table-cell")`);
  check("CSV 点编辑保持原生表格网格，不变成纯文本", await evalJs(`!document.querySelector("#fileViewerStage .work-file-editor")`));
  await evalJs(
    `(() => { const cell = document.querySelector('.work-table-cell[data-row="2"][data-col="2"]'); cell.focus(); cell.textContent = "甲,乙"; cell.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`
  );
  await evalJs(`document.querySelector('[data-table-action="add-row"]').click(); true`);
  await waitFor(`document.querySelectorAll(".work-table-editor tbody tr").length === 4`);
  await evalJs(
    `(() => { const cell = document.querySelector('.work-table-cell[data-row="4"][data-col="0"]'); cell.focus(); cell.textContent = "小米"; cell.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`
  );
  // 粘贴两行进一个格子：画面是两行，保存要按 CSV 的引号规则留下单元格内的换行
  await evalJs(
    `(() => {
      const cell = document.querySelector('.work-table-cell[data-row="1"][data-col="2"]');
      cell.focus();
      cell.textContent = "";
      cell.dispatchEvent(new Event("input", { bubbles: true }));
      const range = document.createRange();
      range.selectNodeContents(cell);
      range.collapse(false);
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const data = new DataTransfer();
      data.setData("text/plain", "第一行\\n第二行");
      cell.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      return true;
    })()`
  );
  await waitFor(`document.querySelector('.work-table-cell[data-row="1"][data-col="2"]').textContent.includes("第二行")`);
  await evalJs(`document.querySelector('[data-work-raw="true"]').click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-file-editor")`);
  check(
    "CSV 夹内粘贴多行按引号规则序列化",
    await evalJs(
      `(() => { const v = document.querySelector("#fileViewerStage .work-file-editor").value; return v.includes('"第一行\\n第二行"'); })()`
    )
  );
  check(
    "CSV 切到源码可看到已序列化的逗号引号与未改行的原引号",
    await evalJs(
      `(() => { const v = document.querySelector("#fileViewerStage .work-file-editor").value; return v.includes('"品名",数量,备注') && v.includes('"甲,乙"'); })()`
    )
  );
  await evalJs(`document.querySelector("[data-work-save]").click(); true`);
  await waitFor(`!document.querySelector(".work-tab.on .work-dirty-dot")`);
  const csvSaved = readFileSync(`${ROOT}/数据表.csv`, "utf8");
  check(
    "CSV 原生表格编辑保存正确",
    csvSaved.includes('"品名",数量,备注') &&
      csvSaved.includes('燕麦,5,"甲,乙"') &&
      csvSaved.includes("小米,,") &&
      csvSaved.includes('"第一行\n第二行"'),
    csvSaved
  );
  // 数据本身以换行结尾的格子（"hello\n"）：只在格首加 X，保存后末尾换行仍要在
  await evalJs(`document.querySelector('[data-work-raw="false"]').click(); true`);
  await waitFor(`!!document.querySelector(".work-table-editor .work-table-cell")`);
  await evalJs(`(() => {
    const cell = document.querySelector('.work-table-cell[data-row="3"][data-col="2"]');
    cell.focus();
    const range = document.createRange();
    range.setStart(cell.firstChild || cell, 0);
    range.collapse(true);
    const selection = document.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return cell.textContent;
  })()`);
  await send("Input.insertText", { text: "X" });
  await waitFor(`document.querySelector('.work-table-cell[data-row="3"][data-col="2"]').textContent === "Xhello\\n"`);
  // 浏览器给空格的占位（<br>）不该被当成一个空行写进文件
  await evalJs(`(() => {
    const cell = document.querySelector('.work-table-cell[data-row="4"][data-col="2"]');
    cell.focus();
    cell.innerHTML = "<br>";
    cell.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  await evalJs(`document.querySelector("[data-work-save]").click(); true`);
  await waitFor(`!document.querySelector(".work-tab.on .work-dirty-dot")`);
  const csvTrailing = readFileSync(`${ROOT}/数据表.csv`, "utf8");
  check(
    "CSV 数据里的末尾换行保留，浏览器的空占位不写进去",
    csvTrailing.includes('换行,1,"Xhello\n"') && csvTrailing.includes("小米,,"),
    csvTrailing
  );

  // 只改一格：没碰过的短行不能因为画面补齐而多出尾逗号，改过的那行也只动该动的格
  await evalJs(`document.querySelector('[data-work-file$="/不等宽.csv"]').click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .file-viewer-table")`);
  await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-table-editor .work-table-cell")`);
  await evalJs(
    `(() => { const cell = document.querySelector('.work-table-cell[data-row="2"][data-col="0"]'); cell.focus(); cell.textContent = "苹果9"; cell.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`
  );
  await evalJs(`document.querySelector("[data-work-save]").click(); true`);
  await waitFor(`!document.querySelector(".work-tab.on .work-dirty-dot")`);
  const raggedSaved = readFileSync(`${ROOT}/不等宽.csv`, "utf8");
  check("只改一格，不等宽的短行保持原样、不长出尾部空列", raggedSaved === "品名,数量,备注\n香蕉,2\n苹果9,1,\n", raggedSaved);

  // 清空短行唯一的格子，不写成会被跳过的物理空行，也不补出一列。
  for (const [ext, split] of [
    ["csv", ","],
    ["tsv", "\t"]
  ]) {
    const name = `空记录.${ext}`;
    await evalJs(`document.querySelector('[data-work-file$="/${name}"]').click(); true`);
    await waitFor(
      `document.querySelector("#fileViewerName").textContent === ${JSON.stringify(name)} && !!document.querySelector("#fileViewerStage .file-viewer-table")`
    );
    await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
    const cell = `.work-table-cell[data-row="1"][data-col="0"]`;
    await waitFor(`document.querySelector(${JSON.stringify(cell)})?.textContent === "甲"`);
    await evalJs(`(() => {
      const cell = document.querySelector(${JSON.stringify(cell)});
      cell.focus();
      const range = document.createRange();
      range.selectNodeContents(cell);
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return true;
    })()`);
    for (const type of ["rawKeyDown", "keyUp"]) {
      await send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
    }
    await waitFor(
      `document.querySelector(${JSON.stringify(cell)})?.textContent === "" && !!document.querySelector(".work-tab.on .work-dirty-dot")`
    );
    await evalJs(`document.querySelector(".work-tab.on [data-work-save]").click(); true`);
    await waitFor(`!document.querySelector(".work-tab.on .work-dirty-dot")`);
    const saved = readFileSync(`${ROOT}/${name}`, "utf8");
    check(`${ext}：清空短行，磁盘仍留单列记录`, saved === `姓名${split}备注\n""\n乙${split}保留\n`, JSON.stringify(saved));
    await evalJs(`document.querySelector(".work-tab.on [data-work-tab-close]").click(); true`);
    await evalJs(`document.querySelector('[data-work-file$="/${name}"]').click(); true`);
    await waitFor(
      `document.querySelector("#fileViewerName").textContent === ${JSON.stringify(name)} && !!document.querySelector("#fileViewerStage .file-viewer-table")`
    );
    const reopened = await evalJs(
      `JSON.stringify([...document.querySelectorAll("#fileViewerStage .file-viewer-table tbody tr")].map(tr => tr.textContent))`
    );
    check(`${ext}：重开后空记录还在原位`, reopened === JSON.stringify(["", "乙保留"]), reopened);
  }

  // 记录之间的物理空行、末尾的多个空行不因为改一格被吞掉（报告 09）
  await evalJs(`document.querySelector('[data-work-file$="/空行.csv"]').click(); true`);
  await waitFor(
    `document.querySelector("#fileViewerName").textContent === "空行.csv" && !!document.querySelector("#fileViewerStage .file-viewer-table")`
  );
  await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-table-editor .work-table-cell")`);
  await evalJs(
    `(() => { const cell = document.querySelector('.work-table-cell[data-row="1"][data-col="0"]'); cell.focus(); cell.textContent = "new"; cell.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`
  );
  await evalJs(`document.querySelector("[data-work-save]").click(); true`);
  await waitFor(`!document.querySelector(".work-tab.on .work-dirty-dot")`);
  const blankSaved = readFileSync(`${ROOT}/空行.csv`, "utf8");
  check("CSV 改一格不吞记录之间的物理空行与末尾空行", blankSaved === "h\nnew\n\nB\n\n", JSON.stringify(blankSaved));

  // 原件在编辑期间被外部改过：保存不覆盖，但不能只报一句就没下文——对照两版、复制草稿、弃稿载入新版
  await evalJs(`document.querySelector('[data-work-file$="/冲突.csv"]').click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .file-viewer-table")`);
  await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-table-editor .work-table-cell")`);
  await evalJs(
    `(() => { const cell = document.querySelector('.work-table-cell[data-row="1"][data-col="0"]'); cell.focus(); cell.textContent = "一"; cell.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`
  );
  writeFileSync(`${ROOT}/冲突.csv`, "甲,乙\n9,8\n外部,改过\n");
  await evalJs(`document.querySelector("[data-work-save]").click(); true`);
  await waitFor(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
  check(
    "原件被外部改过时保存不覆盖",
    readFileSync(`${ROOT}/冲突.csv`, "utf8") === "甲,乙\n9,8\n外部,改过\n",
    readFileSync(`${ROOT}/冲突.csv`, "utf8")
  );
  check(
    "冲突弹层给出对照与复制两条出路",
    await evalJs(
      `document.querySelector("#confirmOk").textContent === "对照两版" && document.querySelector("#confirmCancel").textContent === "复制草稿"`
    )
  );
  await evalJs(`document.querySelector("#confirmOk").click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-diff-head")`);
  check(
    "对照页左边是磁盘上的新版、右边是草稿",
    await evalJs(
      `(() => {
        const stage = document.querySelector("#fileViewerStage");
        const head = stage.querySelector(".work-diff-head")?.textContent || "";
        return head.includes("磁盘上的新版") && head.includes("你的草稿") && stage.textContent.includes("外部") && !!stage.querySelector('[data-work-stale="edit"]') && !!stage.querySelector('[data-work-stale="load"]');
      })()`
    )
  );
  await evalJs(`document.querySelector('[data-work-stale="edit"]').click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-table-editor .work-table-cell")`);
  check(
    "从对照页回到编辑，草稿还在",
    await evalJs(`document.querySelector('.work-table-cell[data-row="1"][data-col="0"]')?.textContent === "一"`)
  );
  // 保护没放宽：再存一次仍是同一个冲突
  await evalJs(`document.querySelector("[data-work-save]").click(); true`);
  await waitFor(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
  check("再存一次仍不放宽覆盖", readFileSync(`${ROOT}/冲突.csv`, "utf8") === "甲,乙\n9,8\n外部,改过\n");
  // 复制草稿：字带走，稿仍留着
  await evalJs(`document.querySelector("#confirmCancel").click(); true`);
  await waitFor(`document.querySelector("#toast")?.textContent === "草稿已复制"`);
  check("复制草稿后草稿仍在", await evalJs(`document.querySelector('.work-table-cell[data-row="1"][data-col="0"]')?.textContent === "一"`));
  // 弃稿载入新版：磁盘上的新版进画面
  await evalJs(`document.querySelector("[data-work-save]").click(); true`);
  await waitFor(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
  await evalJs(`document.querySelector("#confirmOk").click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-diff-head")`);
  await evalJs(`document.querySelector('[data-work-stale="load"]').click(); true`);
  await waitFor(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
  await evalJs(`document.querySelector("#confirmOk").click(); true`);
  await waitFor(`document.querySelector("#fileViewerStage").textContent.includes("外部")`);
  check(
    "弃稿后载入磁盘上的新版",
    await evalJs(
      `!document.querySelector("#fileViewerStage .work-table-editor") && !document.querySelector(".work-tab.on .work-dirty-dot")`
    )
  );

  // 在别的页签上点它的保存朱点：弹层应了「对照两版」就得摊得出来——不能因为当前不是那一张就什么都不出
  await evalJs(`document.querySelector('[data-work-file$="/旁签.csv"]').click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .file-viewer-table")`);
  await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-table-editor .work-table-cell")`);
  await evalJs(
    `(() => { const cell = document.querySelector('.work-table-cell[data-row="1"][data-col="0"]'); cell.focus(); cell.textContent = "一"; cell.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`
  );
  // 换去看别的一份，旁签带着朱点留在后面
  await evalJs(`document.querySelector('[data-work-file$="/一页.txt"]').click(); true`);
  await waitFor(`document.querySelector("#fileViewerStage")?.textContent.includes("只有一页字")`);
  writeFileSync(`${ROOT}/旁签.csv`, "甲,乙\n9,8\n");
  check(
    "旁签不是当前页签，朱点仍在",
    await evalJs(
      `(() => { const tab = [...document.querySelectorAll(".work-tab")].find(el => el.textContent.includes("旁签")); return !!tab?.querySelector("[data-work-save]") && !tab.classList.contains("on"); })()`
    )
  );
  await evalJs(
    `[...document.querySelectorAll(".work-tab")].find(el => el.textContent.includes("旁签")).querySelector("[data-work-save]").click(); true`
  );
  await waitFor(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
  await evalJs(`document.querySelector("#confirmOk").click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-diff-head")`, 8000);
  check(
    "非当前页签的冲突也摊得出对照，并把那一张拨到当前",
    await evalJs(
      `document.querySelector(".work-tab.on")?.textContent.includes("旁签") && document.querySelector("#fileViewerStage").textContent.includes("9,8")`
    ),
    await workState()
  );
  // 复制草稿：说「已复制」就得真把整份稿交给了剪贴板
  await evalJs(
    `(() => {
       window.__copied = null;
       Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { window.__copied = text; } } });
       return true;
     })()`
  );
  await evalJs(`document.querySelector(".work-tab.on [data-work-save]").click(); true`);
  await waitFor(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
  await evalJs(`document.querySelector("#confirmCancel").click(); true`);
  await waitFor(`document.querySelector("#toast")?.textContent === "草稿已复制"`);
  check(
    "复制草稿把整份稿交给剪贴板",
    await evalJs(`window.__copied === "甲,乙\\n一,2\\n"`),
    await evalJs(`JSON.stringify(window.__copied)`)
  );
  // 剪贴板两条路都落空：不能照旧报「已复制」——人正照着这句话把稿弃了
  await evalJs(
    `(() => {
       Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("denied"); } } });
       window.__execCopy = document.execCommand;
       document.execCommand = () => false;
       return true;
     })()`
  );
  await evalJs(`document.querySelector(".work-tab.on [data-work-save]").click(); true`);
  await waitFor(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
  await evalJs(`document.querySelector("#confirmCancel").click(); true`);
  await waitFor(`document.querySelector("#toast")?.textContent === "复制失败，草稿还在"`);
  check("复制失败照实说，稿与朱点都还在", await evalJs(`!!document.querySelector(".work-tab.on .work-dirty-dot")`));
  await evalJs(
    `(() => { delete navigator.clipboard; document.execCommand = window.__execCopy; delete window.__execCopy; return true; })()`
  );
  // 收干净：弃稿载入新版，后面的用例从一张没有朱点的页签接着走
  await evalJs(`document.querySelector('[data-work-stale="load"]').click(); true`);
  await waitFor(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
  await evalJs(`document.querySelector("#confirmOk").click(); true`);
  // 预览把 9,8 拆成两格，撞不上带逗号的原文：认表里那两格与朱点没了
  await waitFor(
    `!document.querySelector(".work-tab.on .work-dirty-dot") && !!document.querySelector("#fileViewerStage .file-viewer-table")`
  );
  check(
    "弃稿后预览换成磁盘上的新版",
    await evalJs(
      `[...document.querySelectorAll("#fileViewerStage .file-viewer-table tbody td")].map(td => td.textContent.trim()).join(",") === "9,8"`
    )
  );

  // 编辑期间原件被外面删掉：写回去会凭空造出一个人已经删掉的文件，对照两版也无从取回。
  // 说的话要与此刻的事实对齐（「原件已不在」不是「被改过」），按钮只留走得通的那条路
  await evalJs(`document.querySelector('[data-work-file$="/删掉.txt"]').click(); true`);
  await waitFor(`document.querySelector("#fileViewerStage pre")?.textContent.includes("要留住的字")`);
  await evalJs(`document.querySelector("#stageWork [data-work-edit]").click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-file-editor")`);
  await evalJs(
    `(() => { const box = document.querySelector("#fileViewerStage .work-file-editor"); box.value = "改过的字。\\n"; box.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`
  );
  unlinkSync(`${ROOT}/删掉.txt`);
  await evalJs(`document.querySelector("[data-work-save]").click(); true`);
  await waitFor(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
  check(
    "原件已被删除时照实说，不报「已被修改」",
    await evalJs(
      `(() => { const title = document.querySelector("#confirmTitle")?.textContent || ""; const body = document.querySelector("#confirmBody")?.textContent || ""; return title.includes("不在") && !title.includes("已被修改") && body.includes("没") && !body.includes("已被修改"); })()`
    ),
    await evalJs(
      `JSON.stringify([document.querySelector("#confirmTitle")?.textContent, document.querySelector("#confirmBody")?.textContent])`
    )
  );
  check(
    "只留走得通的那条路：复制草稿，不摊「对照两版」",
    await evalJs(
      `document.querySelector("#confirmOk").textContent === "复制草稿" && document.querySelector("#confirmCancel").textContent !== "对照两版"`
    ),
    await evalJs(`document.querySelector("#confirmCancel")?.textContent`)
  );
  check("没有凭白把删掉的文件写回来", !existsSync(`${ROOT}/删掉.txt`));
  await evalJs(`document.querySelector("#confirmCancel").click(); true`);
  await waitFor(`document.querySelector("#confirmModal").classList.contains("hidden")`);
  check("点「留着草稿」后稿还在、朱点还在", await evalJs(`!!document.querySelector(".work-tab.on .work-dirty-dot")`));
  await evalJs(
    `(() => {
       window.__copied = null;
       Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { window.__copied = text; } } });
       return true;
     })()`
  );
  await evalJs(`document.querySelector("[data-work-save]").click(); true`);
  await waitFor(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
  await evalJs(`document.querySelector("#confirmOk").click(); true`);
  await waitFor(`document.querySelector("#toast")?.textContent === "草稿已复制"`);
  check("复制草稿把整份稿交了出去", await evalJs(`window.__copied === "改过的字。\\n"`), await evalJs(`JSON.stringify(window.__copied)`));
  await evalJs(`delete navigator.clipboard; true`);
  // 收干净：关掉这一张（稿弃掉），后面的用例从没有朱点的页签接着走
  await evalJs(`document.querySelector(".work-tab.on [data-work-tab-close]").click(); true`);
  await waitFor(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
  await evalJs(`document.querySelector("#confirmCancel").click(); true`);
  await waitFor(`!document.querySelector(".work-tab.on")?.textContent.includes("删掉.txt")`);

  await evalJs(`document.querySelector('[data-work-file$="/笔记本.ipynb"]').click(); true`);
  await waitFor(`document.querySelector("#fileViewerStage pre")?.textContent.includes("print(1)")`);
  await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
  await waitFor(`document.querySelectorAll(".work-ipynb-cell").length === 2`);
  check("Notebook 编辑保留代码输出可见", await evalJs(`document.querySelector(".work-ipynb-out")?.textContent.includes("ok")`));
  await evalJs(
    `(() => { const c = document.querySelectorAll(".work-ipynb-cell")[1]; c.value = "print(2)\\n"; c.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`
  );
  await evalJs(`document.querySelector("[data-work-save]").click(); true`);
  await waitFor(`!document.querySelector(".work-tab.on .work-dirty-dot")`);
  const nbSaved = JSON.parse(readFileSync(`${ROOT}/笔记本.ipynb`, "utf8"));
  check(
    "Notebook 原地编辑保存保留原有结构与输出",
    nbSaved.cells[1].source.join("") === "print(2)\n" && nbSaved.cells[1].outputs[0].text[0] === "ok\n"
  );

  // 笔记本里有 JS 不能精确表示的数字（报告 23）：不进格子编辑，只给源码——整份往返会把没动过的大整数改写
  await evalJs(`document.querySelector('[data-work-file$="/大数.ipynb"]').click(); true`);
  await waitFor(
    `document.querySelector("#fileViewerName").textContent === "大数.ipynb" && !!document.querySelector("[data-work-edit]")`,
    8000
  );
  await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-file-editor")`, 8000).catch(() => {});
  check(
    "笔记本里有大整数：不进格子编辑，只给源码",
    (await evalJs('document.querySelectorAll(".work-ipynb-cell").length === 0')) &&
      (await evalJs('!!document.querySelector("#fileViewerStage .work-file-editor")')) &&
      readFileSync(`${ROOT}/大数.ipynb`, "utf8").includes("9007199254740993")
  );

  // 进编辑：等预览落定、工具条挂出那一枚；Markdown 是块内就地改，切到源码才有一整块编辑框可打字
  const enterEditing = async () => {
    await waitFor(`!!document.querySelector("#workDocMode [data-work-edit]")`);
    await evalJs(
      `(() => { const button = document.querySelector("#workDocMode [data-work-edit]"); if (button.getAttribute("aria-pressed") !== "true") button.click(); return true; })()`
    );
    await waitFor(`document.querySelector("#workDocMode [data-work-edit]")?.getAttribute("aria-pressed") === "true"`);
    await evalJs(`document.querySelector('[data-work-raw="true"]')?.click(); true`);
    await waitFor(`!!document.querySelector("#fileViewerStage .work-file-editor")`);
  };

  // 单击换文件不顶掉带稿的那张临时签：稿在，朱点就在，不必弹窗
  writeFileSync(`${ROOT}/新开.md`, "# 新开\n");
  await evalJs(`document.querySelector("#stageWork [data-work-refresh]").click(); true`);
  await waitFor(`!!document.querySelector('[data-work-file$="/新开.md"]')`);
  await evalJs(`document.querySelector('[data-work-file$="/笔记.md"]').click(); true`);
  await waitFor(`document.querySelector("#fileViewerName")?.textContent.includes("笔记.md")`);
  await enterEditing();
  await waitFor(`!!document.querySelector("#fileViewerStage .work-file-editor")`);
  await evalJs(
    `(() => { const el = document.querySelector("#fileViewerStage .work-file-editor"); el.focus(); el.value += "\\n补一句。"; el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`
  );
  await waitFor(`!!document.querySelector(".work-tab.on .work-dirty-dot")`);
  await evalJs(`document.querySelector('[data-work-file$="/新开.md"]').click(); true`);
  await waitFor(`document.querySelector("#fileViewerName")?.textContent.includes("新开.md")`);
  check(
    "单击换文件另开一张，带稿的那张连着朱点留着",
    await evalJs(
      `!!document.querySelector("#workTabs .work-dirty-dot") && [...document.querySelectorAll("#workTabs [data-work-tab]")].some(button => button.title.includes("笔记.md"))`
    )
  );

  // 有没存的稿要离开（关页签）：问的是「保存 / 放弃」，点别处即取消、稿留着
  await evalJs(`document.querySelector('[data-work-file$="/文档编辑.md"]').click(); true`);
  await waitFor(`document.querySelector("#fileViewerName")?.textContent.includes("文档编辑.md")`);
  await enterEditing();
  await waitFor(`!!document.querySelector("#fileViewerStage .work-file-editor")`);
  await evalJs(
    `(() => { const el = document.querySelector("#fileViewerStage .work-file-editor"); el.focus(); el.value += "\\n再添一行。"; el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`
  );
  await waitFor(`!!document.querySelector(".work-tab.on .work-dirty-dot")`);
  const closeActive = `document.querySelector(".work-tab.on [data-work-tab-close]").click()`;
  await evalJs(`${closeActive}; true`);
  await waitFor(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
  check(
    "关掉有未存改动的页签：问「保存 / 放弃」，不问「取消 / 放弃」",
    await evalJs(
      `document.querySelector("#confirmOk").textContent === "保存" && document.querySelector("#confirmCancel").textContent === "放弃" && /文档编辑[.]md/.test(document.querySelector("#confirmBody").textContent)`
    )
  );
  await evalJs(`document.querySelector("#confirmModal").click(); true`);
  await waitFor(`document.querySelector("#confirmModal").classList.contains("hidden")`);
  check(
    "点别处即取消：页签与未存的稿都留着",
    await evalJs(`!!document.querySelector(".work-tab.on") && !!document.querySelector(".work-tab.on .work-dirty-dot")`)
  );
  await evalJs(`${closeActive}; true`);
  await waitFor(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
  await evalJs(`document.querySelector("#confirmOk").click(); true`);
  await waitFor(`!document.querySelector(".work-tab.on .work-dirty-dot")`);
  check("选「保存」先写盘再关页签", readFileSync(`${ROOT}/文档编辑.md`, "utf8").includes("再添一行。"));
}

// 目录树顶栏操作、右键纸签菜单与行内新建/改名/删除（含 .gitignore 一类点文件）
{
  const contextClick = async selector => {
    const target = `document.querySelector(${JSON.stringify(selector)})`;
    await waitFor(`${target}?.matches(".work-row:not(.renaming)")`);
    await evalJs(`new Promise(resolve => {
      ${target}.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
    })`);
    const point = await evalJs(`(() => {
      const row = ${target};
      if (!row) return null;
      const rect = row.getBoundingClientRect();
      const x = Math.floor(rect.left + rect.width / 2), y = Math.floor(rect.top + rect.height / 2);
      const hit = document.elementFromPoint(x, y);
      return { x, y, hit: hit?.closest(".work-row") === row, actual: hit?.closest(".work-row")?.dataset.workFile || hit?.className || "" };
    })()`);
    if (!point?.hit) throw Error(`右键没有命中 ${selector}: ${JSON.stringify(point)}`);
    const { x, y } = point;
    await send("Input.dispatchMouseEvent", { x, y, type: "mousePressed", button: "right", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { x, y, type: "mouseReleased", button: "right", clickCount: 1 });
    await waitFor(`${target}?.classList.contains("ctx-target") && !!document.querySelector('.chip-pop[data-kind="work-ctx"]')`);
  };
  const keyPress = async (key, code, windowsVirtualKeyCode, modifiers = 0, text = "") => {
    const event = { key, code, windowsVirtualKeyCode, modifiers };
    await send("Input.dispatchKeyEvent", { ...event, type: text ? "keyDown" : "rawKeyDown", ...(text && { text }) });
    await send("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
  };
  await evalJs(
    'if (document.querySelector(\'[data-work-mode="list"]\')?.getAttribute("aria-pressed") !== "true") document.querySelector(\'[data-work-mode="list"]\').click(); true'
  );
  await waitFor('!!document.querySelector(".work-bar [data-work-new]")');

  // 顶栏新建文件：行内展开输入框并支持点文件 .env.test
  await evalJs("document.querySelector('.work-bar [data-work-new=\"file\"]').click(); true");
  await waitFor('document.activeElement?.classList.contains("work-rename")');
  await evalJs('document.activeElement.value = ".env.test"; true');
  await keyPress("Enter", "Enter", 13);
  await waitFor(
    "!!document.querySelector('#workStrips [data-work-file$=\"/.env.test\"]') && document.querySelector('.work-tab.on')?.textContent.includes('.env.test')"
  );
  check(
    "顶栏新建点文件写盘并自动打开页签",
    existsSync(`${ROOT}/.env.test`) && (await evalJs('document.querySelector(".work-tab.on")?.textContent.includes(".env.test")'))
  );

  // 右键文件行：浮出文件纸签，不含文件夹专属项
  await contextClick('#workStrips [data-work-file$="/.env.test"]');
  await waitFor("document.querySelector('.chip-pop[data-kind=\"work-ctx\"]') !== null");
  const ctxDiag = await evalJs(`JSON.stringify((() => {
      const pop = document.querySelector('.chip-pop[data-kind="work-ctx"]');
      const ids = [...pop.querySelectorAll("[data-menu]")].map(el => el.dataset.menu);
      const row = document.querySelector('#workStrips [data-work-file$="/.env.test"]');
      return { ctx: !!row?.classList.contains("ctx-target"), cls: row?.className || "", ids };
    })())`);
  const ctxInfo = JSON.parse(ctxDiag);
  check(
    "右键文件行高亮目标并展示文件菜单（无新建与夹内搜索）",
    ctxInfo.ctx &&
      ctxInfo.ids.includes("open") &&
      ctxInfo.ids.includes("native") &&
      ctxInfo.ids.includes("reveal") &&
      ctxInfo.ids.includes("rename") &&
      ctxInfo.ids.includes("delete") &&
      !ctxInfo.ids.includes("newfile") &&
      !ctxInfo.ids.includes("search"),
    ctxDiag
  );
  // 点重命名改作 .env.local
  await evalJs('document.querySelector(\'.chip-pop[data-kind="work-ctx"] [data-menu="rename"]\').click(); true');
  await waitFor('document.activeElement?.classList.contains("work-rename") && !document.querySelector(".work-row.ctx-target")');
  await evalJs('document.activeElement.value = ".env.local"; true');
  await keyPress("Enter", "Enter", 13);
  await waitFor("!!document.querySelector('#workStrips [data-work-file$=\"/.env.local\"]')");
  check(
    "行内重命名同步写盘与已打开页签",
    existsSync(`${ROOT}/.env.local`) &&
      !existsSync(`${ROOT}/.env.test`) &&
      (await evalJs('document.querySelector(".work-tab.on")?.textContent.includes(".env.local")'))
  );
  // 编辑中的稿在文件改名后仍存得回新名字：CustomConfig 已在上面嗅探为文本
  await evalJs(`document.querySelector('[data-work-file$="/CustomConfig"]').click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .file-viewer-code") && !!document.querySelector("[data-work-edit]")`);
  await evalJs(`document.querySelector("[data-work-edit]").click(); true`);
  await waitFor(`!!document.querySelector("#fileViewerStage .work-file-editor")`);
  await evalJs(
    `(() => { const ta = document.querySelector("#fileViewerStage .work-file-editor"); ta.value = "改名后的稿\\n"; ta.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`
  );
  await waitFor(
    'document.querySelector(".work-tab.on")?.textContent.includes("CustomConfig") && !!document.querySelector(".work-tab.on .work-dirty-dot")'
  );
  await contextClick('#workStrips [data-work-file$="/CustomConfig"]');
  await waitFor("document.querySelector('.chip-pop[data-kind=\"work-ctx\"]') !== null");
  await evalJs('document.querySelector(\'.chip-pop[data-kind="work-ctx"] [data-menu="rename"]\').click(); true');
  await waitFor('document.activeElement?.classList.contains("work-rename")');
  await evalJs('document.activeElement.value = "CustomConfig2"; true');
  await keyPress("Enter", "Enter", 13);
  await waitFor("!!document.querySelector('#workStrips [data-work-file$=\"/CustomConfig2\"]')");
  await evalJs(`document.querySelector("[data-work-save]").click(); true`);
  await waitFor(`!document.querySelector(".work-tab.on .work-dirty-dot")`);
  const renamedDraft = readFileSync(`${ROOT}/CustomConfig2`, "utf8");
  check("改名后的编辑稿存到新名字下", renamedDraft === "改名后的稿\n" && !existsSync(`${ROOT}/CustomConfig`), renamedDraft);
  // 改名回包给的是相对那个根的路径：页签与稿仍须记在绝对路径上，从树上再点同一份才命得中原稿，而不是又开一张
  const tabPaths = `[...document.querySelectorAll("#workTabs .work-tab button[role=tab]")].map(button => button.title.split(" · ")[0])`;
  check(
    "改名后页签记在绝对路径上，不是相对路径",
    await evalJs(`${tabPaths}.some(path => path.endsWith("/CustomConfig2")) && !${tabPaths}.includes("CustomConfig2")`),
    await evalJs(`JSON.stringify(${tabPaths})`)
  );
  const tabState = `(() => {
    const tabs = [...document.querySelectorAll("#workTabs .work-tab")];
    const title = el => (el.querySelector("button[role=tab]")?.title || "").split(" · ")[0];
    return {
      total: tabs.length,
      mine: tabs.filter(el => title(el).endsWith("/CustomConfig2")).length,
      active: tabs.filter(el => el.classList.contains("on")).map(title),
      editor: !!document.querySelector("#fileViewerStage .work-file-editor")
    };
  })()`;
  const beforeOpen = JSON.parse(await evalJs(`JSON.stringify(${tabState})`));
  await evalJs(`document.querySelector('[data-work-file$="/CustomConfig2"]').click(); true`);
  const afterOpen = JSON.parse(await evalJs(`JSON.stringify(${tabState})`));
  check(
    "改名后从树上再点同一份，仍命中原来那张稿与页签",
    afterOpen.total === beforeOpen.total && afterOpen.mine === 1 && afterOpen.editor,
    JSON.stringify({ beforeOpen, afterOpen })
  );

  // 右键引用到对话
  await contextClick('#workStrips [data-work-file$="/.env.local"]');
  await waitFor('document.querySelector(\'.chip-pop[data-kind="work-ctx"] [data-menu="quote"]\') !== null');
  await evalJs('document.querySelector(\'.chip-pop[data-kind="work-ctx"] [data-menu="quote"]\').click(); true');
  check(
    "右键引用到对话写入输入框引文",
    await evalJs(
      '!document.querySelector("#composerQuote").classList.contains("hidden") && document.querySelector("#composerQuote").textContent.includes(".env.local")'
    )
  );
  await evalJs('document.querySelector("#composerQuote button")?.click(); true');

  // 顶栏新建文件夹并测试文件夹右键（在终端中打开 + 在此文件夹中搜索）
  await evalJs("document.querySelector('.work-bar [data-work-new=\"dir\"]').click(); true");
  await waitFor('document.activeElement?.classList.contains("work-rename")');
  await evalJs('document.activeElement.value = "新建子夹"; true');
  await keyPress("Enter", "Enter", 13);
  await waitFor("!!document.querySelector('#workStrips [data-work-dir$=\"/新建子夹\"]')");
  writeFileSync(`${ROOT}/新建子夹/in-folder.txt`, "folder-needle\n");

  await contextClick('#workStrips [data-work-dir$="/新建子夹"]');
  await waitFor("document.querySelector('.chip-pop[data-kind=\"work-ctx\"]') !== null");
  await evalJs('document.querySelector(\'.chip-pop[data-kind="work-ctx"] [data-menu="terminal"]\').click(); true');
  await waitFor('document.querySelector("#workTerminal").clientHeight > 100');
  check("文件夹右键在终端中打开切换到该目录", await evalJs('document.querySelector("#workTerminalPrompt").title.includes("新建子夹")'));
  await evalJs("document.querySelector('#workTerminal [data-work-terminal]').click(); true");
  await waitFor('document.querySelector("#workTerminal").clientHeight === 0');

  await contextClick('#workStrips [data-work-dir$="/新建子夹"]');
  await waitFor('document.querySelector(\'.chip-pop[data-kind="work-ctx"] [data-menu="search"]\') !== null');
  await evalJs('document.querySelector(\'.chip-pop[data-kind="work-ctx"] [data-menu="search"]\').click(); true');
  await waitFor('!document.querySelector("#workFind").classList.contains("hidden")');
  await evalJs(
    '(() => { const f = document.querySelector("#workFind"); f.querySelector("input").value = "folder-needle"; f.requestSubmit(); return true; })()'
  );
  await waitFor("!!document.querySelector('#workStrips [data-work-file$=\"/新建子夹/in-folder.txt\"]')");
  check("在此文件夹中搜索只命中该子目录内文件", await evalJs('document.querySelectorAll("#workStrips [data-work-file]").length === 1'));
  await evalJs('document.querySelector("#workStrips [data-work-file]").click(); true');
  await waitFor('document.querySelector("#fileViewerStage")?.textContent.includes("folder-needle")');
  check("点夹内搜索的命中能打开文件", await evalJs('document.querySelector(".work-tab.on")?.textContent.includes("in-folder.txt")'));
  await evalJs("document.querySelector('[data-work-mode=\"list\"]').click(); true");
  await waitFor("!!document.querySelector('#workStrips [data-work-dir$=\"/新建子夹\"]')");

  // 右键空白处弹出精简菜单。直接以列表容器为目标：树里的条目随用例增减，靠「底部留白」的
  // 坐标认空白并不可靠——内容一长，那一点就落到某一行上
  await evalJs(
    `(() => { const el = document.querySelector("#workStrips"); el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); return true; })()`
  );
  await waitFor("document.querySelector('.chip-pop[data-kind=\"work-ctx\"]') !== null");
  check(
    "右键目录空白处弹出空白菜单（无全部折叠、无删改）",
    await evalJs(`(() => {
      const ids = [...document.querySelectorAll('.chip-pop[data-kind="work-ctx"] [data-menu]')].map(el => el.dataset.menu);
      return ids.includes("newfile") && ids.includes("newdir") && ids.includes("refresh") && ids.includes("reveal") && !ids.includes("rename") && !ids.includes("delete");
    })()`)
  );
  await keyPress("Escape", "Escape", 27);
  await waitFor("!document.querySelector('.chip-pop[data-kind=\"work-ctx\"]')");

  // Del 快捷键确认删除文件与文件夹
  await evalJs("document.querySelector('#workStrips [data-work-file$=\"/.env.local\"]').focus(); true");
  await keyPress("Delete", "Delete", 46);
  await waitFor('!document.querySelector("#confirmModal").classList.contains("hidden")');
  await evalJs('document.querySelector("#confirmOk").click(); true');
  await waitFor("!document.querySelector('#workStrips [data-work-file$=\"/.env.local\"]')");
  check("Del 删除文件移出磁盘与页签", !existsSync(`${ROOT}/.env.local`));

  await contextClick('#workStrips [data-work-dir$="/新建子夹"]');
  await waitFor('document.querySelector(\'.chip-pop[data-kind="work-ctx"] [data-menu="delete"]\') !== null');
  await evalJs('document.querySelector(\'.chip-pop[data-kind="work-ctx"] [data-menu="delete"]\').click(); true');
  await waitFor('!document.querySelector("#confirmModal").classList.contains("hidden")');
  await evalJs('document.querySelector("#confirmOk").click(); true');
  await waitFor("!document.querySelector('#workStrips [data-work-dir$=\"/新建子夹\"]')");
  check("删除非空文件夹连同子件一并移除", !existsSync(`${ROOT}/新建子夹`));
  // 删掉多张页签所在的目录后，当前签与画面要对得上（报告 11）：夹具 [页签夹/a, 页签夹/b, 停在这里, 另一件]，
  // 当前停在「停在这里」；删掉页签夹后应仍停在它，而不是落到下一张
  mkdirSync(`${ROOT}/页签夹`, { recursive: true });
  writeFileSync(`${ROOT}/页签夹/a.txt`, "A\n");
  writeFileSync(`${ROOT}/页签夹/b.txt`, "B\n");
  writeFileSync(`${ROOT}/停在这里.md`, "# 停在这里的正文\n");
  writeFileSync(`${ROOT}/另一件.md`, "# 另一件\n");
  await evalJs(
    'if (document.querySelector(\'[data-work-mode="list"]\')?.getAttribute("aria-pressed") !== "true") document.querySelector(\'[data-work-mode="list"]\').click(); true'
  );
  await evalJs('document.querySelector("[data-work-refresh]")?.click(); true');
  await waitFor(`!!document.querySelector('#workStrips [data-work-dir$="/页签夹"]')`, 8000);
  await evalJs(`document.querySelector('#workStrips [data-work-dir$="/页签夹"]').click(); true`);
  await waitFor(`!!document.querySelector('#workStrips [data-work-file$="/页签夹/a.txt"]')`);
  for (const name of ["页签夹/a.txt", "页签夹/b.txt", "停在这里.md", "另一件.md"]) {
    await evalJs(
      `(() => { const row = document.querySelector('#workStrips [data-work-file$="/${name}"]'); row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); return true; })()`
    );
    await waitFor(
      `[...document.querySelectorAll("#workTabs .work-tab")].some(tab => tab.textContent.includes(${JSON.stringify(name.split("/").pop())}))`,
      8000
    );
  }
  await evalJs("document.querySelector('#workStrips [data-work-file$=\"/停在这里.md\"]').click(); true");
  await waitFor('document.querySelector(".work-tab.on")?.textContent.includes("停在这里")', 8000);
  await evalJs(
    `(() => { const row = document.querySelector('#workStrips [data-work-dir$="/页签夹"]'); row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, buttons: 2, clientX: 40, clientY: 40 })); return true; })()`
  );
  await waitFor('document.querySelector(\'.chip-pop[data-kind="work-ctx"] [data-menu="delete"]\') !== null');
  await evalJs('document.querySelector(\'.chip-pop[data-kind="work-ctx"] [data-menu="delete"]\').click(); true');
  await waitFor('!document.querySelector("#confirmModal").classList.contains("hidden")');
  await evalJs('document.querySelector("#confirmOk").click(); true');
  await waitFor(`!document.querySelector('#workStrips [data-work-dir$="/页签夹"]')`, 8000);
  await waitFor('document.querySelector(".work-tab.on")?.textContent.includes("停在这里")', 8000).catch(() => {});
  check(
    "删掉目录后当前签与画面仍停在原来那一张",
    (await evalJs('document.querySelector(".work-tab.on")?.textContent.includes("停在这里")')) &&
      (await evalJs('document.querySelector("#fileViewerStage")?.textContent.includes("停在这里的正文")'))
  );

  // 两趟行内提交交错（报告 12）：新建那一趟的回执迟到，回来时改名这一趟正在飞。
  // 回执只该清自己那一趟的标记——把后来这一趟的也清掉，改名输入框还开着，再按一次回车就重复发一遍
  writeFileSync(`${ROOT}/交错乙.txt`, "乙\n");
  await evalJs('document.querySelector("[data-work-refresh]")?.click(); true');
  await waitFor(`!!document.querySelector('#workStrips [data-work-file$="/交错乙.txt"]')`, 8000);
  await evalJs(`(() => {
    const orig = window.fetch;
    window.__moveCalls = 0;
    window.__restoreFetch2 = () => { window.fetch = orig; };
    window.fetch = (url, opts) => {
      const body = typeof opts?.body === "string" ? opts.body : "";
      if (!String(url).includes("/api/bus/send")) return orig(url, opts);
      let wait = 0;
      if (body.includes("/api/archive/move")) {
        window.__moveCalls += 1;
        wait = 900;
      } else if (body.includes("/api/work/write")) wait = 400;
      if (!wait) return orig(url, opts);
      return new Promise((resolve, reject) => setTimeout(() => orig(url, opts).then(resolve, reject), wait));
    };
    return true;
  })()`);
  // 甲趟：新建一个文件，回执 400ms 后才到
  await evalJs("document.querySelector('.work-bar [data-work-new=\"file\"]').click(); true");
  await waitFor('document.activeElement?.classList.contains("work-rename")');
  await evalJs('document.activeElement.value = "交错新件.txt"; true');
  await keyPress("Enter", "Enter", 13);
  await sleep(100);
  // 乙趟：新建还在飞的时候开一次改名，回执 900ms。
  // 先把焦点从那行新建输入框上移开：移除它时浏览器会派 focusout，冲击同一个重画循环
  await evalJs("document.activeElement?.blur?.(); true");
  await evalJs(
    `(() => { const row = document.querySelector('#workStrips [data-work-file$="/交错乙.txt"]'); row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, buttons: 2, clientX: 40, clientY: 40 })); return true; })()`
  );
  await waitFor('document.querySelector(\'.chip-pop[data-kind="work-ctx"] [data-menu="rename"]\') !== null');
  await evalJs('document.querySelector(\'.chip-pop[data-kind="work-ctx"] [data-menu="rename"]\').click(); true');
  await waitFor('document.activeElement?.classList.contains("work-rename")');
  await evalJs('document.activeElement.value = "交错乙改.txt"; true');
  await keyPress("Enter", "Enter", 13);
  // 新建那一趟的回执先到（约 400ms），旧代码此时会把改名这一趟的标记清掉
  await sleep(500);
  await evalJs('document.querySelector("#workStrips .work-rename")?.focus(); true');
  await keyPress("Enter", "Enter", 13);
  await sleep(900);
  await evalJs("window.__restoreFetch2?.(); true");
  const moveCalls = await evalJs("window.__moveCalls");
  check("两趟行内提交交错：迟到的回执不放开后一趟，改名只发一次", moveCalls === 1, String(moveCalls));
  check("两趟行内提交交错：改名照旧落盘", existsSync(`${ROOT}/交错乙改.txt`));
  // 反方向：先改甲，在甲回执前打开乙、写好新名字。甲落盘后可刷新列表，不能清乙的输入。
  for (const name of ["迟到改名甲.txt", "迟到改名乙.txt"]) writeFileSync(`${ROOT}/${name}`, "x\n");
  await evalJs('document.querySelector("[data-work-refresh]")?.click(); true');
  await waitFor(`!!document.querySelector('#workStrips [data-work-file$="/迟到改名乙.txt"]')`, 8000);
  await evalJs(`(() => {
    const orig = window.fetch;
    window.__restoreRenameFetch = () => { window.fetch = orig; };
    window.fetch = (url, opts) => {
      const body = typeof opts?.body === "string" ? opts.body : "";
      if (!String(url).includes("/api/bus/send") || !body.includes("/api/archive/move") || !body.includes("迟到改名甲.txt"))
        return orig(url, opts);
      return new Promise((resolve, reject) => {
        window.__releaseOldRename = () => orig(url, opts).then(resolve, reject);
      });
    };
    return true;
  })()`);
  const startDelayedRename = async (name, next) => {
    await evalJs(`(() => {
      const row = document.querySelector('#workStrips [data-work-file$="/${name}"]');
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, buttons: 2, clientX: 40, clientY: 40 }));
      return true;
    })()`);
    await waitFor(`!!document.querySelector('.chip-pop[data-kind="work-ctx"] [data-menu="rename"]')`);
    await evalJs(`document.querySelector('.chip-pop[data-kind="work-ctx"] [data-menu="rename"]').click(); true`);
    await waitFor('document.activeElement?.classList.contains("work-rename")');
    await evalJs(`document.activeElement.value = ${JSON.stringify(next)}; true`);
  };
  try {
    await startDelayedRename("迟到改名甲.txt", "甲已改.txt");
    await keyPress("Enter", "Enter", 13);
    await waitFor('typeof window.__releaseOldRename === "function"');
    await evalJs("document.activeElement?.blur?.(); true");
    await startDelayedRename("迟到改名乙.txt", "乙已改.txt");
    await evalJs("window.__releaseOldRename(); true");
    await waitFor(`!!document.querySelector('#workStrips [data-work-file$="/甲已改.txt"]')`, 8000);
    const preserved = await evalJs(`(() => {
      const input = document.querySelector('#workStrips [data-work-file$="/迟到改名乙.txt"] .work-rename');
      return input?.value === "乙已改.txt" && input === document.activeElement;
    })()`);
    check("旧改名回执落盘后保留下一趟的输入和值", preserved && existsSync(`${ROOT}/甲已改.txt`));
    if (preserved) {
      await keyPress("Enter", "Enter", 13);
      await waitFor(`!!document.querySelector('#workStrips [data-work-file$="/乙已改.txt"]')`, 8000);
      check("旧改名回执之后下一趟仍能落盘", existsSync(`${ROOT}/乙已改.txt`));
    }
  } finally {
    await evalJs("window.__restoreRenameFetch?.(); true");
  }
  // 建件回执跨过换根（报告 10）：新建还没回话就点面包屑换到上一层；迟到的回执不能把旧根的名字拼到新根上，
  // 也不能拿旧根的文件打开页签（文件本身仍按旧根写盘）
  await evalJs(`(() => {
    const orig = window.fetch;
    window.__restoreFetch = () => { window.fetch = orig; };
    window.fetch = (url, opts) => {
      const body = typeof opts?.body === "string" ? opts.body : "";
      if (String(url).includes("/api/bus/send") && body.includes("/api/work/write")) {
        return new Promise((resolve, reject) => setTimeout(() => orig(url, opts).then(resolve, reject), 900));
      }
      return orig(url, opts);
    };
    return true;
  })()`);
  await evalJs("document.querySelector('.work-bar [data-work-new=\"file\"]').click(); true");
  await waitFor('document.activeElement?.classList.contains("work-rename")');
  await evalJs('document.activeElement.value = "晚到的.txt"; true');
  await keyPress("Enter", "Enter", 13);
  await sleep(100);
  await evalJs('(() => { const crumb = document.querySelector("#workCrumbs [data-work-dir]"); crumb?.click(); return !!crumb; })()');
  await sleep(1500);
  await evalJs("window.__restoreFetch?.(); true");
  check(
    "新建回执迟到、根已换：不打开旧根的页签，文件仍按旧根写盘",
    existsSync(`${ROOT}/晚到的.txt`) &&
      (await evalJs('![...document.querySelectorAll("#workTabs .work-tab")].some(tab => tab.textContent.includes("晚到的"))'))
  );
}

check("全程没有页面异常", await evalJs(`window.__yanExceptions.length === 0`), await evalJs(`JSON.stringify(window.__yanExceptions)`));
close();
process.exit(0);
