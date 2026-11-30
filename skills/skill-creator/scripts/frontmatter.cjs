"use strict";

// SKILL.md 头上那段 YAML 只认用得着的几种写法：key: 值、引号里的值、| 与 > 的块、缩进续行
function skillHead(text) {
  return /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
}
function parseSkill(text) {
  const match = skillHead(text);
  if (!match) return { meta: {}, body: text.replace(/^﻿/, "") };
  const meta = {},
    lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(lines[i]);
    if (!kv) continue;
    let value = kv[2].trim();
    // 行尾注释只在引号之外；双引号与单引号先各认自己的转义。
    const double = /^("(?:\\.|[^"\\])*")(?:\s+#.*)?$/.exec(value),
      single = /^'((?:''|[^'])*)'(?:\s+#.*)?$/.exec(value);
    if (double) {
      try {
        value = JSON.parse(double[1]);
      } catch {
        value = double[1].slice(1, -1);
      }
    } else if (single) value = single[1].replace(/''/g, "'");
    else {
      value = value.replace(/(?:^|\s+)#.*$/, "").trim();
      if (/^[|>][+-]?$/.test(value)) {
        const block = [];
        while (i + 1 < lines.length && (/^\s/.test(lines[i + 1]) || !lines[i + 1].trim())) block.push(lines[++i].trim());
        value = value[0] === "|" ? block.join("\n") : block.join(" ");
      } else while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) value += " " + lines[++i].trim();
    }
    meta[kv[1]] = String(value).trim();
  }
  return { meta, body: text.slice(match[0].length) };
}

module.exports = { parseSkill, skillHead };
