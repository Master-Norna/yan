// 言 · 桥接 · 执事的文字：文本文件的编码认读与写回、PowerShell 的编码指令与 CLIXML 报错还原、截尾、数行、对不上时找最像的一段。纯函数
"use strict";
const { isUtf8 } = require("node:buffer");
const fs = require("node:fs");
const path = require("node:path");
const { decodeEntities } = require("../web.js");

// 切行与行比法都与页面共用（src/15-tools/05-line-ops.js）：页面将普通脚本拼进闭包，这里整段读进去取函数
/** @type {{ splitLines: (text: string) => string[], lcsOps: (a: string[], b: string[]) => Array<[string, string]> }} */
const { splitLines, lcsOps } = new Function(
  `"use strict";\n${fs.readFileSync(path.join(__dirname, "../../src/15-tools/05-line-ops.js"), "utf8")}\nreturn { splitLines, lcsOps };`
)();

function tail(text, limit) {
  return text.length > limit ? `…（前面 ${text.length - limit} 字已省略）\n${text.slice(-limit)}` : text;
}
// PowerShell 脚本一律走 -EncodedCommand（UTF-16LE base64）：引号、换行、$ 符号都不经过命令行解析
function encodePowerShell(script) {
  return Buffer.from(script, "utf16le").toString("base64");
}
// stderr 被重定向时，PowerShell 会把错误记录序列化成 CLIXML（#< CLIXML <Objs>…）；还原成纯文字，模型与步骤卡看到的都是可读的报错
function decodeClixml(text) {
  if (!text.includes("#< CLIXML") && !text.includes('<S S="Error">')) return text;
  const unescape = value => decodeEntities(value).replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  const errorsOf = block => [...block.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map(match => unescape(match[1])).join("");
  return text
    .replace(/#< CLIXML\r?\n?<Objs[\s\S]*?<\/Objs>/g, errorsOf)
    .replace(/<Obj S="progress"[\s\S]*?<\/Obj>/g, "")
    .replace(/<S S="Error">([\s\S]*?)<\/S>/g, (_, body) => unescape(body))
    .replace(/#< CLIXML\r?\n?|<\/?Objs[^>]*>/g, "")
    .replace(/\r\n/g, "\n")
    .trim();
}
// 文本文件的编码：UTF-8（可带 BOM）为常；Windows PowerShell 5.1 的 > 与 Out-File 写出的是带 BOM 的 UTF-16LE，老的中文文件多是 GBK。
// 认得出的都解成文字，真是二进制（没有 BOM 却有 NUL）才回 null。UTF-8 里夹着零星几个坏字节的仍按 UTF-8 读，不整篇改按 GBK 读成乱码。
// 严格合法的 UTF-8 直接留下——文件里本来就写着 U+FFFD 时那是真内容，不是坏字节，不能拿它当好坏的证据。
// 只有真的解不成 UTF-8 才进判据：在解出来的非 ASCII 字里比好坏，坏字节解成的 U+FFFD 比好字少，就还是 UTF-8。
// 按比例两头都会错：短文件末字断一个字节（二十个汉字里一个坏）就过百分之一，整篇被当成 GBK 读成乱码；
// 反过来以 ASCII 为主、只夹几个 GBK 汉字的老文件，坏字节占比不到百分之一，汉字却全成了 U+FFFD。
// 比好坏两边都不吃亏：一处断口只出一个 U+FFFD，好字却是成篇的；真是 GBK 的「你好」按 UTF-8 解出三个 U+FFFD、一个好字也没有，判 GBK。
// 好字按字节数记：三字节以上的字记一个，两字节的字（希腊、西里尔这段）记半个——GBK 被误读时凑巧配上对的几乎都是两字节序列，
// 真 UTF-8 的中文是三个字节。这样「系统信息」这类短 GBK 句不会因为配上几对两字节字就被判成 UTF-8
function decodeText(buffer) {
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf)
    return { text: buffer.subarray(3).toString("utf8"), encoding: "utf-8-bom" };
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return { text: buffer.subarray(2).toString("utf16le"), encoding: "utf-16le" };
  if (buffer[0] === 0xfe && buffer[1] === 0xff) {
    const body = Buffer.from(buffer.subarray(2, 2 + ((buffer.length - 2) & ~1)));
    return { text: body.swap16().toString("utf16le"), encoding: "utf-16be" };
  }
  if (buffer.subarray(0, 4096).includes(0)) return null;
  const text = buffer.toString("utf8");
  if (isUtf8(buffer)) return { text, encoding: "utf-8" };
  let bad = 0,
    good = 0;
  for (const char of text) {
    if (char === "\uFFFD") bad++;
    else if (char >= "\u0800") good++;
    else if (char > "\u007f") good += 0.5;
  }
  // 整篇 ASCII、只夹一个坏字节（下载截断、别的工具写坏）：没有好字可比，仍按 UTF-8 读，不整篇当 GBK 转码。
  // 真 GBK 的一个汉字按 UTF-8 解通常出两个以上 U+FFFD，不会落进这一条
  if (bad < good || (good === 0 && bad === 1)) return { text, encoding: "utf-8" };
  return { text: new TextDecoder("gb18030").decode(buffer), encoding: "gbk" };
}
// 按原来的编码写回；GBK 编不回去（Node 只会编 UTF-8 / UTF-16），给 null，由调用者拒绝
function encodeText(text, encoding) {
  if (encoding === "utf-8") return Buffer.from(text, "utf8");
  if (encoding === "utf-8-bom") return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]);
  if (encoding === "utf-16le") return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
  if (encoding === "utf-16be") return Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, "utf16le").swap16()]);
  return null;
}
// 行数按惯例：末尾的换行不算多一行（"a\nb\n" 是 2 行），空文件 0 行
function countLines(text) {
  const value = String(text || "");
  if (!value) return 0;
  let lines = value.endsWith("\n") ? 0 : 1;
  for (let at = value.indexOf("\n"); at !== -1; at = value.indexOf("\n", at + 1)) lines++;
  return lines;
}

// edit_file 的 old 对不上时：文件里最像它的那一段，照现在的样子带行号交回。
// 拿 old 的每一行（去掉首尾空白）到文件里找同样的行，各自推出「old 若从这里开始」的起点，起点得票最多的那段即是；
// 太短的行（}、else:、空行）满文件都是，不投票，除非 old 里只有这种行。票太少（多行的 old 只对上一行）的不算像，宁可不给
// 满文件重复的行也不投票：生成的分隔线、同一句空函数体指不出旧文在哪一段，却让票表按「old 的行数 × 出现次数」涨——
// 二十万行同一句的文件里对一段一千行的 old，一回就是上亿次（桥接单线程，所有对话一起停几秒）。总数另有上限，
// 再多也按「不像」处理：宁可回「请先 read_file」，不占住桥接
const NEAR_REPEAT = 32,
  NEAR_VOTES = 200000;
function nearestPassage(source, oldText, { context = 1, maxLines = 60 } = {}) {
  const lines = String(source).split(/\r?\n/),
    want = String(oldText).split(/\r?\n/),
    keyed = want.map((line, k) => ({ k, text: line.trim() })).filter(item => item.text);
  if (!keyed.length) return "";
  const strong = keyed.filter(item => item.text.length >= 8),
    voters = strong.length ? strong : keyed;
  const at = new Map();
  lines.forEach((line, i) => {
    const text = line.trim();
    if (!text) return;
    const seen = at.get(text);
    if (seen) seen.push(i);
    else at.set(text, [i]);
  });
  const votes = new Map();
  let spent = 0;
  for (const { k, text } of voters) {
    const hits = at.get(text) || [];
    if (hits.length > NEAR_REPEAT) continue;
    for (const i of hits) {
      votes.set(i - k, (votes.get(i - k) || 0) + 1);
      if (++spent >= NEAR_VOTES) break;
    }
    if (spent >= NEAR_VOTES) break;
  }
  let best = null,
    score = 0;
  for (const [start, count] of votes) if (count > score || (count === score && start < best)) [best, score] = [start, count];
  if (best === null || score < Math.min(2, voters.length)) return "";
  const from = Math.max(0, best - context),
    to = Math.min(lines.length, best + want.length + context, from + maxLines),
    width = String(to).length;
  return lines
    .slice(from, to)
    .map((line, i) => `${String(from + i + 1).padStart(width)}│${line}`)
    .join("\n");
}

// 覆盖写一份文件时，改动要给人看全：按改动取，每处连同前后各 context 行。只存旧侧的行——
// 新的一侧整份还在这一步的参数（step.arguments）里，页面画的时候从那儿取，不另存第二份。
// 每块记下两侧的行号：页面按号取新侧、按号写「跳过 N 行未改」。不设字数上限，改动一处不落
function changeHunks(oldText, newText, { context = 3 } = {}) {
  const a = splitLines(String(oldText ?? "")),
    b = splitLines(String(newText ?? "")),
    ops = lcsOps(a, b),
    oldAt = new Int32Array(ops.length + 1),
    newAt = new Int32Array(ops.length + 1);
  let added = 0,
    removed = 0;
  for (let k = 0; k < ops.length; k++) {
    const kind = ops[k][0];
    oldAt[k + 1] = oldAt[k] + (kind === "i" ? 0 : 1);
    newAt[k + 1] = newAt[k] + (kind === "d" ? 0 : 1);
    if (kind === "i") added++;
    else if (kind === "d") removed++;
  }
  // 改动在 ops 里的区间，前后各带 context 行未改的；挨上的并成一块
  const ranges = [];
  for (let k = 0; k < ops.length; k++) {
    if (ops[k][0] === "s") continue;
    let end = k;
    while (end < ops.length && ops[end][0] !== "s") end++;
    const from = Math.max(0, k - context),
      to = Math.min(ops.length, end + context),
      last = ranges.at(-1);
    if (last && from <= last.to) last.to = to;
    else ranges.push({ from, to });
    k = end - 1;
  }
  const rows = [],
    hunks = ranges.map(({ from, to }) => {
      for (let k = from; k < to; k++) if (ops[k][0] !== "i") rows.push(ops[k][1]);
      return {
        oldStart: oldAt[from],
        newStart: newAt[from],
        oldCount: oldAt[to] - oldAt[from],
        newCount: newAt[to] - newAt[from]
      };
    });
  return { hunks, old: rows.join("\n"), added, removed };
}

module.exports = {
  tail,
  encodePowerShell,
  decodeClixml,
  decodeText,
  encodeText,
  countLines,
  splitLines,
  changeHunks,
  nearestPassage
};
