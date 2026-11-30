// 言 · 安装规格与卸载名不是一回事：Python 名照 PEP 503 归一化，npm 保留 scope。
// 不能从路径、URL 等规格可靠认出包名时不猜；保留未知的已选包时也不猜该卸什么。
"use strict";

function packageName(spec, kind) {
  const text = String(spec).trim();
  if (kind === "pip") {
    const match = /^([a-z0-9][a-z0-9._-]*)(?:\[[a-z0-9_,. -]+\])?\s*(?=$|[<>=!~;@])/i.exec(text);
    return match ? match[1].toLowerCase().replace(/[-_.]+/g, "-") : null;
  }
  const match = /^((?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*)(?=$|@)/i.exec(text);
  return match ? match[1] : null;
}

function droppedPackages(previous, chosen, kind) {
  const kept = chosen.map(spec => packageName(spec, kind));
  if (kept.includes(null)) return [];
  const names = new Set(kept);
  return [...new Set(previous.map(spec => packageName(spec, kind)).filter(name => name && !names.has(name)))];
}

module.exports = { packageName, droppedPackages };
