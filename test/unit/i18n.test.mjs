// 多语言：中文界面 t 原样返回；英文表的译文与原文的变量对得上；带变量的句子、单复数、桥接回的整句报错照表换
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { load } from "./harness.mjs";
const EN = createRequire(import.meta.url)("../../i18n/en.js");

test("中文界面：t 与 tr 原样返回", () => {
  const { t, tr, LANG } = load(["t", "tr", "LANG"]);
  assert.equal(LANG, "zh");
  assert.equal(t("测试连接"), "测试连接");
  const n = 3;
  assert.equal(t`已取回 ${n} 个模型`, "已取回 3 个模型");
  assert.equal(tr("连不上上游接口：ECONNREFUSED"), "连不上上游接口：ECONNREFUSED");
});

test("文字解码：空文件、单字节、UTF-16 都解得开", () => {
  const { decodeTextBytes } = load(["decodeTextBytes"]);
  assert.equal(decodeTextBytes(new Uint8Array(0)), "");
  assert.equal(decodeTextBytes(new Uint8Array([0x61])), "a");
  assert.equal(decodeTextBytes(new Uint8Array([0xff, 0xfe, 0x61, 0x00])), "a");
  assert.equal(decodeTextBytes(new Uint8Array([0x61, 0x62, 0x63]).subarray(2)), "c");
});

test("英文表：译文里的变量都出自原文，原文的变量译文都用上了", () => {
  const indices = text => new Set([...text.matchAll(/\{(\d+)(?:\|[^}]*)?\}/g)].map(m => m[1]));
  for (const [key, value] of Object.entries(EN)) {
    assert.equal(typeof value, "string", key);
    assert.ok(value.length > 0, `空译文：${key}`);
    const from = indices(key),
      to = indices(value);
    for (const i of to) assert.ok(from.has(i), `译文多出 {${i}}：${key}`);
    for (const i of from) assert.ok(to.has(i), `译文漏了 {${i}}：${key}`);
  }
});

// 源码里 t("…")、t`…${x}…` 的键（变量记作 {0}、{1}……，同 t 的拼法）；嵌着的模板与字符串跳过，注释行不算
function sourceKeys(src) {
  src = src.replace(/^\s*(?:\/\/|\/?\*).*$/gm, "");
  const keys = [],
    cook = text => text.replace(/\\(.)/g, (_, c) => ({ n: "\n", t: "\t" })[c] ?? c);
  for (const m of src.matchAll(/\bt\(\s*(["'`])((?:(?!\1)[^\\$]|\\.)*)\1\s*\)/g)) keys.push(cook(m[2]));
  for (let at = src.indexOf("t`"); at >= 0; at = src.indexOf("t`", at + 2))
    if (!/[\w$.]/.test(src[at - 1] || "")) keys.push(cook(readTemplate(src, at + 2)[0]));
  return keys;
}
function readTemplate(src, i) {
  let key = "",
    n = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") {
      key += src.slice(i, i + 2);
      i += 2;
    } else if (c === "`") return [key, i + 1];
    else if (c === "$" && src[i + 1] === "{") {
      i = skipExpr(src, i + 2);
      key += `{${n++}}`;
    } else {
      key += c;
      i++;
    }
  }
  return [key, i];
}
function skipExpr(src, i) {
  let depth = 1;
  while (i < src.length) {
    const c = src[i];
    if (c === "`") i = readTemplate(src, i + 1)[1];
    else if (c === '"' || c === "'") {
      for (i++; i < src.length && src[i] !== c; i += src[i] === "\\" ? 2 : 1);
      i++;
    } else {
      if (c === "{") depth++;
      else if (c === "}" && !--depth) return i + 1;
      i++;
    }
  }
  return i;
}
// 给模型看的话（工具结果、对话引擎拼的上下文、图的校验）不进表，这几处整片不查；界面上的零星几句另记
const MODEL_FACING = ["14-chat-engine/", "15-tools/", "19-intent/00-core.js", "13-files/30-extract.js"];
const MODEL_KEYS = new Set([
  "我说「打开浏览器」即指这个",
  "点：网页左 {0}、上 {1}{2}",
  "圈：网页左 {0}、上 {1}，宽 {2}、高 {3}{4}",
  "划：自网页左 {0}、上 {1} 至左 {2}、上 {3}{4}",
  "游目 · {0}{1}",
  "附图「{0}」上的朱笔是用户画上去的；位置是网页视口里的 CSS 像素，与附图同一取景",
  "网页里选中的一段：{0}",
  "音{0}" // 音量那一排点前的字，同印章
]);

test("英文表：界面上用到的话都有译文（印章即单个汉字，不译）", () => {
  const root = fileURLToPath(new URL("../../src/", import.meta.url)),
    missing = [];
  for (const rel of readdirSync(root, { recursive: true })) {
    const file = String(rel).replace(/\\/g, "/");
    if (!file.endsWith(".js") || MODEL_FACING.some(prefix => file.startsWith(prefix))) continue;
    for (const key of sourceKeys(readFileSync(root + file, "utf8"))) {
      const han = key.replace(/\{\d+\}/g, "").match(/[一-鿿]/g) || [];
      if (han.length > 1 && !EN[key] && !MODEL_KEYS.has(key)) missing.push(`${file}：${key}`);
    }
  }
  assert.deepEqual([...new Set(missing)], []);
});

test("英文表：对话引擎拼进历史的方括号注记是给模型看的话，不进表", () => {
  // 压缩包、过大文件的注记随历史发给模型，不是界面文字；英文表里出现即说明被误包了译文
  const root = fileURLToPath(new URL("../../src/14-chat-engine/", import.meta.url)),
    notes = new Set();
  for (const rel of readdirSync(root, { recursive: true })) {
    const file = String(rel).replace(/\\/g, "/");
    if (!file.endsWith(".js")) continue;
    for (const key of sourceKeys(readFileSync(root + file, "utf8"))) if (key.startsWith("\n\n[")) notes.add(key);
  }
  assert.ok(notes.size > 0, "没扫到 14-chat-engine 的方括号注记");
  assert.deepEqual(
    [...notes].filter(key => EN[key]),
    [],
    "给模型看的话不该收进英文表"
  );
});

test("英文界面：整句、带变量的句子、单复数、桥接的报错", () => {
  globalThis.YAN_EN = EN;
  try {
    const { t, tr, LANG } = load(["t", "tr", "LANG"]);
    assert.equal(LANG, "en");
    assert.equal(t("测试连接"), "Test connection");
    assert.equal(t("表里没有的话"), "表里没有的话");
    const one = 1,
      many = 3;
    assert.equal(t`已取回 ${many} 个模型`, "Fetched 3 models");
    assert.equal(t`${one}问`, "1 question");
    assert.equal(t`${many}问`, "3 questions");
    // 桥接回的整句：变量里的中文也照表换
    assert.equal(tr("连不上上游接口：ECONNREFUSED"), "Can't reach the API: ECONNREFUSED");
    assert.equal(tr("搜索引擎暂时不可用：连接超时"), "Search engine unavailable: Connection timed out");
    // 几乎全是变量的句式不拿来套别的话
    assert.equal(tr("这一问没有结果"), "这一问没有结果");
    // 步骤上存的是中文原文，画出来时照语言换；嵌着的几段也各自换
    const { stepText } = load(["stepText"]);
    assert.equal(stepText("已写入"), "Written");
    assert.equal(stepText("12 行 · 3 KB · 覆盖"), "12 lines · 3 KB · overwrite");
    assert.equal(stepText("后台 b1 · 已结束 · 退出码 0 · 出沙箱"), "Background b1 · finished · exit code 0 · outside sandbox");
    assert.equal(stepText(undefined), "");
    // 变量本就是中文（查的关键词）：句式照换，关键词原样留着
    assert.equal(stepText("关键词「中文」"), 'Query "中文"');
    assert.equal(stepText("关键词「中文」 · 已写入"), 'Query "中文" · Written');
    // 复合与较新工具的步骤摘要同样不留中文原文
    assert.equal(stepText("自 100 字 · 500 字 · 截"), "from char 100 · 500 chars · truncated");
    assert.equal(stepText("3 步 · 改 2 个文件 · 撮要 1 回 · 5 秒"), "3 steps · 2 files changed · Summary 1× · 5s");
    assert.equal(stepText("2 个服务"), "2 servers");
    for (const label of ["预设已改", "工具已变", "跳转未跟", "内网未连", "审查未成", "指令为空", "未读取", "未覆盖", "笔记为空"])
      assert.doesNotMatch(stepText(label), /[一-鿿]/, label);
  } finally {
    delete globalThis.YAN_EN;
  }
});

test("翻阅网页：续读到末段或仍有后文，当前和旧行迹各段单位都对", async () => {
  globalThis.YAN_EN = EN;
  try {
    const { TOOLS, stepHtml, mockPage } = load([
      "TOOLS",
      "stepHtml",
      `mockPage: total => {
        bridgePrivate = async () => ({ data: { title: "Page", url: "https://example.com", text: "x".repeat(500), total } });
      }`
    ]);
    for (const [total, suffix, enSuffix] of [
      [599, "", ""],
      [600, " · 截", " · truncated"]
    ]) {
      mockPage(total);
      const step = { id: "s1", name: "fetch_page", status: "done" };
      const out = await TOOLS.get(step.name).run(step, { url: "https://example.com", offset: 99 }, {});
      step.result = out.display;
      assert.equal(step.result, `自 100 字 · 500 字${suffix}`);
      const meta = card => stepHtml(card).match(/<span class="tool-meta" title="">([^<]*)<\/span>/)?.[1];
      const expected = `from char 100 · 500 chars${enSuffix}`;
      assert.equal(meta(step), expected);
      assert.equal(meta(JSON.parse(JSON.stringify(step))), expected);
    }
  } finally {
    delete globalThis.YAN_EN;
  }
});

test("生图：当前和旧行迹的提示词照原样显示，包括恰好像摘要的字", () => {
  globalThis.YAN_EN = EN;
  try {
    const { stepHtml, exportToolTrail } = load(["stepHtml", "exportToolTrail"]);
    for (const note of ["画一张架构图，展示 2 个服务", "2 个服务", "已写入 · 2 个服务 <&>"]) {
      const step = { id: "s1", name: "generate_image", status: "running", title: "作画", note, expanded: true };
      const expected = note.replace("<&>", "&lt;&amp;&gt;");
      const body = card => stepHtml(card).match(/<div class="tool-note">([^<]*)<\/div>/)?.[1];
      assert.equal(body(step), expected);
      const archived = JSON.parse(JSON.stringify({ ...step, status: "done", title: "图.png" }));
      assert.equal(body(archived), expected);
      // 没记标题的旧步骤，导出行迹也用备注原文。
      assert.ok(exportToolTrail({ steps: [{ ...archived, title: "" }] }).includes(` · ${note} → done`));
    }
  } finally {
    delete globalThis.YAN_EN;
  }
});

test("英文表：工具静态 display 字符串均有英文译文", () => {
  globalThis.YAN_EN = EN;
  try {
    const { stepText } = load(["stepText"]);
    const root = fileURLToPath(new URL("../../src/15-tools/", import.meta.url));
    const missing = [];
    for (const rel of readdirSync(root, { recursive: true })) {
      const file = String(rel).replace(/\\/g, "/");
      if (!file.endsWith(".js")) continue;
      const src = readFileSync(root + file, "utf8");
      for (const m of src.matchAll(/\bdisplay:\s*"([^"\n]*[一-鿿][^"\n]*)"(?!\s*\+)/g)) {
        const text = m[1];
        if (/[一-鿿]/.test(stepText(text))) missing.push(`${file}：${text}`);
      }
    }
    assert.deepEqual([...new Set(missing)], []);
  } finally {
    delete globalThis.YAN_EN;
  }
});

test("英文界面：工作区打开、保存与预览的桥接原因", () => {
  globalThis.YAN_EN = EN;
  try {
    const { errorDetail } = load(["errorDetail"]);
    for (const [message, expected] of [
      ["文件不存在：文档/原件.md", "File doesn't exist: 文档/原件.md"],
      ["文件不存在：a.md；同名的在：别处/a.md", "File doesn't exist: a.md. Same name at: 别处/a.md"],
      ["文件不存在：a.md；./ 下有：b.md、c.md", "File doesn't exist: a.md. In ./: b.md、c.md"],
      ["文件不存在：a.md；./ 下有：b.md、c.md 等 12 项", "File doesn't exist: a.md. In ./: b.md、c.md (12 items total)"],
      ["路径经过链接越出了工作目录：文档", "Path follows a link outside the workspace: 文档"],
      ["没有这一件：E:/卷宗/a.md", "No such file: E:/卷宗/a.md"],
      ["原件在保存途中被别处改动", "The original file was changed elsewhere during saving"],
      ["不可预览此目录中的网页", "Web pages in this folder can't be previewed"],
      ["须是本机目录内的一件网页", "Select a web page in a local folder"],
      ["网页草稿内容过大或无效", "The web page draft is too large or invalid"],
      ["网页不在可预览范围内", "The web page is outside the preview scope"],
      ["文件超过 8 MB，不予读取", "Files larger than 8 MB can't be opened"],
      ["二进制文件，不予读取", "Binary files can't be opened"]
    ]) {
      assert.equal(errorDetail(new Error(message), Infinity), expected);
    }
  } finally {
    delete globalThis.YAN_EN;
  }
});

test("英文界面：工作区新建重名、终端 cd 与工作目录校验的桥接原因", () => {
  globalThis.YAN_EN = EN;
  try {
    const { errorDetail } = load(["errorDetail"]);
    for (const [message, expected] of [
      ["notes.md 已存在", "notes.md already exists"],
      ["目标不是目录", "The target is not a folder"],
      ["不可将整个磁盘作为工作目录", "A whole drive can't be the working folder"],
      ["工作目录必须是完整的绝对路径：/tmp/work", "The working folder must be a full absolute path: /tmp/work"],
      [
        "工作目录必须是完整的绝对路径（须带盘符，如 D:\\项目）：C:\\work",
        "The working folder must be a full absolute path (with a drive letter, e.g. D:\\Project): C:\\work"
      ],
      [
        "工作目录已不存在，请重新发送以重建，或另起对话",
        "The working folder no longer exists. Send the message again to recreate it, or start a new chat."
      ]
    ]) {
      const out = errorDetail(new Error(message), Infinity);
      assert.equal(out, expected);
      assert.doesNotMatch(out, /[一-鿿]/);
    }
    // 文件名里的中文是数据，不当作句式再翻一遍
    assert.equal(errorDetail(new Error("目标不是目录 已存在"), Infinity), "目标不是目录 already exists");
  } finally {
    delete globalThis.YAN_EN;
  }
});

test("英文界面：更新面板的下载与安装失败也经 tr", async () => {
  globalThis.YAN_EN = EN;
  try {
    const makeEl = (extra = {}) => ({
      textContent: "",
      innerHTML: "",
      title: "",
      disabled: false,
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {} },
      addEventListener(type, fn) {
        this[type] = fn;
      },
      querySelector: () => null,
      append() {},
      ...extra
    });
    const label = makeEl(),
      status = makeEl(),
      version = makeEl(),
      nav = makeEl();
    const button = makeEl({ querySelector: selector => (selector === "span" ? label : null) });
    const dom = {
      createElement: () => makeEl(),
      querySelector: selector =>
        ({
          ".settings-nav": nav,
          "#releaseFooter": null,
          "#releaseCheck": button,
          "#releaseStatus": status,
          "#releaseVersion": version
        })[selector] || null
    };
    const f = load([
      "renderReleaseFooter",
      `setup: (dom, request) => {
        document = dom;
        bridge = request;
        bootstrap.store = "S1";
        bootstrap.version = "1.4.23";
      }`
    ]);
    const tick = () => new Promise(resolve => setImmediate(resolve));
    const run = async failAt => {
      const calls = [];
      f.setup(dom, async route => {
        calls.push(route);
        if (route === "/api/update/check") return { status: "available", version: "2.0.0", url: "https://example.com/a.zip" };
        if (route === "/api/update/download") {
          if (failAt === "download") throw Error("正在安装更新，请稍候");
          return { version: "2.0.0" };
        }
        if (route === "/api/update/install") throw Error("正在安装更新，请稍候");
        throw Error("unexpected " + route);
      });
      status.textContent = "";
      f.renderReleaseFooter();
      button.click();
      await tick();
      button.click();
      await tick();
      if (failAt === "install") {
        button.click();
        await tick();
      }
      return { status: status.textContent, calls };
    };
    for (const failAt of ["download", "install"]) {
      const { status: shown } = await run(failAt);
      assert.equal(shown, "An update is already being installed. Please wait.");
      assert.doesNotMatch(shown, /[一-鿿]/);
    }
  } finally {
    delete globalThis.YAN_EN;
  }
});
