#!/usr/bin/env node
// 拼接规则：prompts/ 与 src/ 下的 .js 拼成页面请求的 /support.js、styles/ 下的 .css 拼成 /app.css（零依赖，没有转译；子目录就地展开）。
// 内置提示词排在最前、闭包之外：各自往 window.YAN_PROMPTS 上挂一份，src/ 开头取用；加一份提示词只需放进目录。
// 桥接按请求即时拼（../server.js），改完刷新即生效；不落成文件——言离不开桥接，没有谁读一份落盘的产物，留着只会与源码对不上。
// 单元测试（test/unit/harness.mjs）照同一份清单拼
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const SRC = path.join(ROOT, "src"),
  PROMPTS = path.join(ROOT, "prompts"),
  STYLES = path.join(ROOT, "styles");
const SCRIPT_HEAD = '(() => {\n  "use strict";\n',
  SCRIPT_TAIL = "})();\n";

// 按名字排序逐段拼；子目录就地展开（如 src/15-tools/），目录名的序号定它在整体里的位置
function partsOf(dir, extension) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter(entry => !entry.name.startsWith("."))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap(entry => {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) return partsOf(file, extension);
      return entry.name.endsWith(extension) ? [file] : [];
    });
}
// 段名写相对于仓库的路径：src/15-tools/10-web.js
const partName = file => path.relative(ROOT, file).replace(/\\/g, "/");
// 版本戳：文件名、大小、修改时间一起算，任何一段改了都会变
function stampOf(files) {
  return files
    .map(file => {
      const stat = fs.statSync(file);
      return `${partName(file)}:${stat.size}:${Math.floor(stat.mtimeMs)}`;
    })
    .join("|");
}
// 逐段接起，每段前一行注释标出段名（open / close 是注释的两头）
const joinParts = (files, open, close = "") =>
  files
    .map(file => {
      const text = fs.readFileSync(file, "utf8");
      return `${open} ---- ${partName(file)} ----${close}\n${text.endsWith("\n") ? text : text + "\n"}`;
    })
    .join("\n");
// 拼接结果的缓存：文件名、大小、修改时间（stamp）没变就交回上一份——页面带着 If-None-Match 再来时，
// 不必把 2 MB 脚本重读一遍。交出去的是同一份对象，调用方只读；任一段改了，stamp 变，下次重建。
let scriptCache = null,
  styleCache = null;
function bundleScript() {
  const prompts = partsOf(PROMPTS, ".js"),
    sources = partsOf(SRC, ".js"),
    files = [...prompts, ...sources],
    stamp = stampOf(files);
  if (scriptCache?.stamp === stamp) return scriptCache;
  scriptCache = {
    text: `${joinParts(prompts, "//")}\n${SCRIPT_HEAD}${joinParts(sources, "  //")}${SCRIPT_TAIL}`,
    stamp,
    files
  };
  return scriptCache;
}
function bundleStyles() {
  const files = partsOf(STYLES, ".css"),
    stamp = stampOf(files);
  if (styleCache?.stamp === stamp) return styleCache;
  styleCache = { text: joinParts(files, "/*", " */"), stamp, files };
  return styleCache;
}
// 单挑几份：游目摊开本机文档时包的那一页只要基础、正文与预览器那几节，不必背整套界面样式。
// 名字写相对 styles/ 的路径；认不得的跳过（挪了文件不至于让整页没样式）
/** @param {string[]} names */
function stylesAt(names) {
  return joinParts(
    names.map(name => path.join(STYLES, name)).filter(file => fs.existsSync(file)),
    "/*",
    " */"
  );
}
module.exports = {
  bundleScript,
  bundleStyles,
  stylesAt,
  // 独立文档页借一段无闭包依赖的页面脚本，不带整份 support.js。
  scriptAt: (/** @type {string} */ name) => fs.readFileSync(path.join(SRC, name), "utf8"),
  scriptParts: () => partsOf(SRC, ".js"),
  scriptStamp: () => stampOf([...partsOf(PROMPTS, ".js"), ...partsOf(SRC, ".js")]),
  styleStamp: () => stampOf(partsOf(STYLES, ".css")),
  SCRIPT_HEAD,
  SCRIPT_TAIL
};
