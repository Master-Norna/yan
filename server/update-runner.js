// 言 · 更新执行器：由桥接复制到临时目录、用一份临时 Node 起，等旧桥接退出后把新包换上去。
// 它不 require 项目里的任何文件：换到一半时，那些文件已经可能不在原处了。
// 参数是一份 JSON（argv[2] 指过去）：{ pid, port, programDir, zip, version, target, log, noStart }。
// 日志写在存储根的 更新/更新日志.txt；失败尽力回滚到旧目录。
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { spawn } = require("node:child_process");

const isWindows = process.platform === "win32";
// 解开后的总量上限：真包解开约 200 MB（包内那份 Node 最大），再翻几倍也够；中央目录里的 size 可以撒谎，按实际字节算
const MAX_EXTRACTED = 900 * 1024 * 1024;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const stamp = () => new Date().toISOString();

function createLog(file) {
  return message => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `[${stamp()}] ${message}\n`, "utf8");
    } catch {}
  };
}

// —— ZIP：只认普通 ZIP（中央目录 + deflate/stored），言自己的便携包就是这样打的 ——
function endOfCentralDirectory(buffer) {
  const min = Math.max(0, buffer.length - 22 - 0xffff);
  for (let at = buffer.length - 22; at >= min; at--) if (buffer.readUInt32LE(at) === 0x06054b50) return at;
  throw Error("不是完整的 ZIP（找不到目录末尾）");
}
function zipEntries(buffer) {
  const end = endOfCentralDirectory(buffer),
    count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw Error("ZIP 的目录损坏");
    const nameLength = buffer.readUInt16LE(at + 28),
      extraLength = buffer.readUInt16LE(at + 30),
      commentLength = buffer.readUInt16LE(at + 32);
    entries.push({
      name: buffer.toString("utf8", at + 46, at + 46 + nameLength),
      method: buffer.readUInt16LE(at + 10),
      packed: buffer.readUInt32LE(at + 20),
      size: buffer.readUInt32LE(at + 24),
      mode: (buffer.readUInt32LE(at + 38) >>> 16) & 0xffff,
      offset: buffer.readUInt32LE(at + 42)
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}
function zipData(buffer, entry, max = 0) {
  const at = entry.offset;
  if (buffer.readUInt32LE(at) !== 0x04034b50) throw Error("ZIP 的条目损坏");
  const start = at + 30 + buffer.readUInt16LE(at + 26) + buffer.readUInt16LE(at + 28),
    body = buffer.subarray(start, start + entry.packed);
  if (entry.method === 0) return Buffer.from(body);
  // 中央目录里的 size 可以撒谎（声明 1 字节、解出 8 MB）：解压时就按预算封顶，别等解出来再量
  if (entry.method === 8) return max > 0 ? zlib.inflateRawSync(body, { maxOutputLength: max }) : zlib.inflateRawSync(body);
  throw Error(`不支持的压缩方式 ${entry.method}`);
}
// 真实路径（跟着链接走到底）也要落在目标之内：目标目录里原有的 junction、软链同样会把写入带出去
function insideReal(dir, realRoot) {
  try {
    const real = fs.realpathSync(dir);
    return real === realRoot || real.startsWith(realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep);
  } catch {
    return false;
  }
}
function isLinked(file) {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}
// 解开到 target；条目名、链接目标、真实落在哪儿，三样都得在 target 之内。返回文件数。
// 解开后的总量按实际写出的字节算，挨着上限就不解了
function extractZip(zipFile, target, limit = MAX_EXTRACTED) {
  const buffer = fs.readFileSync(zipFile),
    root = path.resolve(target);
  fs.mkdirSync(root, { recursive: true });
  const realRoot = fs.realpathSync(root);
  let files = 0,
    written = 0;
  for (const entry of zipEntries(buffer)) {
    const name = entry.name.replace(/\\/g, "/");
    if (!name) continue;
    const to = path.resolve(root, name);
    if (to !== root && !to.startsWith(root + path.sep)) throw Error("ZIP 里有一条指向目录外的路径");
    if (name.endsWith("/")) {
      fs.mkdirSync(to, { recursive: true });
      continue;
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (!insideReal(path.dirname(to), realRoot)) throw Error("ZIP 里有一条会写到目录外的路径");
    // 预算恰好用尽时不再解：zipData 的 max 为 0 是「不限」，别让这一步把上限放空
    const budget = limit - written;
    if (budget <= 0) throw Error("更新包解开后超过大小上限");
    let data;
    try {
      data = zipData(buffer, entry, budget);
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === "ERR_BUFFER_TOO_LARGE") throw Error("更新包解开后超过大小上限");
      throw error;
    }
    if ((entry.mode & 0xf000) === 0xa000) {
      const link = path.resolve(path.dirname(to), data.toString("utf8"));
      if (link !== root && !link.startsWith(root + path.sep)) throw Error("ZIP 里有一条指到目录外的链接");
      if (isWindows) fs.writeFileSync(to, data);
      else {
        fs.rmSync(to, { force: true });
        fs.symlinkSync(data.toString("utf8"), to);
      }
    } else {
      written += data.length;
      if (written > limit) throw Error("更新包解开后超过大小上限");
      // 原处若是个链接，写进去会顺着它落到别处
      if (isLinked(to)) fs.rmSync(to, { force: true });
      fs.writeFileSync(to, data);
      if (entry.mode & 0o111) fs.chmodSync(to, entry.mode & 0o777 || 0o755);
    }
    files++;
  }
  return files;
}

// —— 替换与启动 ——
function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name),
      dest = path.join(to, entry.name);
    if (entry.isDirectory()) {
      // 旧目录里同名的一处若是链接，写进去会落到别处：先把它换成真目录
      if (isLinked(dest)) {
        fs.rmSync(dest, { recursive: true, force: true });
        fs.mkdirSync(dest, { recursive: true });
      }
      copyTree(source, dest);
    } else if (entry.isSymbolicLink()) {
      fs.rmSync(dest, { force: true });
      fs.symlinkSync(fs.readlinkSync(source), dest);
    } else {
      if (isLinked(dest)) fs.rmSync(dest, { force: true });
      fs.copyFileSync(source, dest);
    }
  }
}
// 旧目录先整体让开（干净、可回滚）；目录里有进程的当前工作目录时 Windows 不让改名，退回逐文件覆盖
async function swap(programDir, staging, log) {
  const backup = `${programDir}.old-${Date.now()}`;
  for (let i = 0; i < 120; i++) {
    if (i === 0 || i % 10 === 0) log(`把旧目录让开（第 ${i + 1} 次）`);
    try {
      fs.renameSync(programDir, backup);
    } catch (error) {
      if (!["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"].includes(error.code) || i === 119) break;
      await sleep(500);
      continue;
    }
    try {
      fs.renameSync(staging, programDir);
      return { backup, mode: "rename" };
    } catch (error) {
      try {
        fs.renameSync(backup, programDir);
      } catch {}
      throw error;
    }
  }
  log("旧目录让不开（可能还有进程把它当工作目录），改为逐文件覆盖");
  try {
    copyTree(staging, programDir);
  } catch (error) {
    throw Error(`覆盖新文件失败：${error.message}`);
  }
  return { backup: "", mode: "copy" };
}
function launch(programDir) {
  const [command, args] = isWindows ? [path.join(programDir, "言.exe"), []] : ["/usr/bin/open", [path.join(programDir, "start.command")]];
  try {
    const child = spawn(command, args, { cwd: programDir, detached: true, stdio: "ignore", windowsHide: false });
    // 起不来也别把执行器带崩：失败路径上还等着记日志、退出
    child.on("error", () => {});
    child.unref();
  } catch {}
}
async function gone(pid, timeout) {
  if (!pid) return true;
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await sleep(300);
  }
  return false;
}
async function started(port, version, timeout) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/bootstrap`, { signal: AbortSignal.timeout(1500) });
      if (response.ok) {
        const info = /** @type {{ version?: string }} */ (await response.json());
        if (!version || info.version === version) return true;
      }
    } catch {}
    await sleep(500);
  }
  return false;
}
function checkPackage(dir, version) {
  const manifest = path.join(dir, "package.json");
  let found = "";
  try {
    const data = /** @type {{ version?: string }} */ (JSON.parse(fs.readFileSync(manifest, "utf8")));
    found = typeof data?.version === "string" ? data.version : "";
  } catch {}
  if (found !== version) throw Error(`新包里的版本是 ${found || "未知"}，不是 ${version}`);
  const entry = isWindows ? "言.exe" : "start.command";
  if (!fs.existsSync(path.join(dir, entry))) throw Error(`新包里没有 ${entry}`);
  return true;
}

async function main() {
  const params = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const log = createLog(params.log);
  log(`开始更新到 ${params.version}（${params.zip}）`);
  const staging = `${params.programDir}.new-${Date.now()}`;
  let backup = "",
    bridgeGone = false,
    waited = false;
  try {
    fs.rmSync(staging, { recursive: true, force: true });
    let count;
    if (isWindows) count = extractZip(params.zip, staging);
    else {
      fs.mkdirSync(staging, { recursive: true });
      const { execFileSync } = require("node:child_process");
      execFileSync("/usr/bin/ditto", ["-x", "-k", params.zip, staging], { stdio: "ignore" });
      count = -1;
    }
    const packageDir = path.join(staging, "言");
    checkPackage(packageDir, params.version);
    log(`新包已解开${count >= 0 ? `（${count} 件）` : ""}`);
    waited = true;
    if (!(await gone(params.pid, 90000))) throw Error("旧桥接一直没有退出");
    bridgeGone = true;
    log("旧桥接已退出");
    const swapped = await swap(params.programDir, packageDir, log);
    backup = swapped.backup;
    log(`已换上 ${params.version}（${swapped.mode === "rename" ? "整目录" : "逐文件"}）`);
    if (params.noStart) {
      log("测试模式：不启动新版本");
      return;
    }
    launch(params.programDir);
    if (!(await started(params.port, params.version, 40000))) throw Error("新版本没有起来");
    log("新版本已起来");
    if (backup) {
      try {
        fs.rmSync(backup, { recursive: true, force: true });
      } catch (error) {
        log(`旧目录暂时删不掉（${error.message}），留着等下次清理`);
      }
    }
  } catch (error) {
    log(`更新失败：${error.message}`);
    if (backup) {
      try {
        fs.rmSync(params.programDir, { recursive: true, force: true });
        fs.renameSync(backup, params.programDir);
        log("已回滚到旧目录");
        if (!params.noStart) launch(params.programDir);
      } catch (restore) {
        log(`回滚也没成：${restore.message}`);
      }
    } else if (!params.noStart) {
      // 还没动过旧目录（解包、核版本这类失败）：旧版就在原地，把它拉起来，别把用户按在
      // 「更新没成，应用自己关掉了」这一步。旧桥接在回执之后才退，解包失败可能比它早，
      // 所以先等它走完——上面已经等过 90 秒的那一回不再等
      const down = bridgeGone || (!waited && (await gone(params.pid, 30000)));
      const entry = path.join(params.programDir, isWindows ? "言.exe" : "start.command");
      if (!down) log("旧桥接还开着，旧版本没动");
      else if (fs.existsSync(entry)) {
        launch(params.programDir);
        log("已重新拉起旧版本");
      } else log(`旧目录里没有 ${path.basename(entry)}，请手动打开`);
    }
    process.exitCode = 1;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

module.exports = { extractZip, zipEntries, checkPackage };
if (require.main === module) main();
