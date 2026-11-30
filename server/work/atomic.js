"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

// 先写同目录临时文件，写成后才替换原件；保留原文件权限与目录内链接的落点。
// verify 在替换前最后核一次原件（人的保存带着读时的指纹）：临时文件已备好、原件还没换，
// 这中间别处写入就当场作废，不是等下一次读才知道。它只收窄窗口，不与任意外部程序做原子条件替换。
module.exports = async function writeTextAtomic(file, content, signal, verify) {
  signal?.throwIfAborted();
  const link = await fs.promises.lstat(file).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const target = link?.isSymbolicLink() ? await fs.promises.realpath(file) : file;
  const original = await fs.promises.stat(target).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  // 临时名照抄基名会在 Windows 上出事：a.txt:ads 的冒号把临时件变成 .a.txt 的一条数据流，
  // 换名失败后 0 字节的 .a.txt 会留下来。临时件只用合法字符，正式落点仍按原名交给调用方判。
  const base = path.basename(target).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_"),
    temporary = path.join(path.dirname(target), `.${base}.${randomUUID()}.tmp`);
  try {
    signal?.throwIfAborted();
    const handle = await fs.promises.open(temporary, "wx", original?.mode);
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (original) await fs.promises.chmod(temporary, original.mode);
    // 停止要盖住写临时文件与刷盘的等待，原件在最后一步才替换。
    await replace(temporary, target, signal, verify);
  } finally {
    await fs.promises.rm(temporary, { force: true }).catch(() => {});
  }
};
// 替换原件。Windows 上目标文件被索引器、杀毒程序或同步盘短暂打开时，rename 会回 EPERM / EACCES / EBUSY：
// 等几个很短的间隔再试同一份临时文件；永久错误仍原样交给调用方（与 server/http.js 的 replaceFile 同口径）
async function replace(temporary, target, signal, verify) {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    if (verify && !(await verify())) throw Object.assign(Error("原件在保存途中被别处改动"), { code: "YAN_STALE" });
    signal?.throwIfAborted();
    try {
      return await fs.promises.rename(temporary, target);
    } catch (error) {
      if (attempt >= 3 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      await new Promise(resolve => setTimeout(resolve, 15 * 2 ** attempt));
    }
  }
}
