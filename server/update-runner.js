// 言 · 更新执行器：由桥接复制到临时目录、用一份临时 Node 起，等旧桥接退出后把新包换上去。
// 它不 require 项目里的任何文件：换到一半时，那些文件已经可能不在原处了。
// 参数是一份 JSON（argv[2] 指过去）：{ pid, port, programDir, zip, version, target, log, noStart }。
// 日志写在存储根的 更新/更新日志.txt；整目录换不上就保留旧版，换上去之后失败的才回滚。
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const { spawn, spawnSync } = require("node:child_process");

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
// 旧目录先整体让开（干净、可回滚）。让不开就保留旧版：不再逐文件覆盖——覆盖到一半出错会留下新旧混装，
// 也没有一份完整的旧目录可回。Windows 上目录里有进程的当前工作目录时就会让不开，提示关掉后重试即可。
async function swap(programDir, staging, log, { attempts = 120, delay = 500 } = {}) {
  const backup = `${programDir}.old-${Date.now()}`;
  let moved = false;
  for (let i = 0; i < attempts; i++) {
    if (i === 0 || i % 10 === 0) log(`把旧目录让开（第 ${i + 1} 次）`);
    try {
      fs.renameSync(programDir, backup);
      moved = true;
      break;
    } catch (error) {
      if (!["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"].includes(error.code)) throw error;
      if (i === attempts - 1) break;
      await sleep(delay);
    }
  }
  if (!moved) throw Error("安装目录被占用，无法整体换新；请关掉仍在其中运行的进程后重试（旧版本未动）");
  try {
    fs.renameSync(staging, programDir);
    return { backup, mode: "rename" };
  } catch (error) {
    try {
      fs.renameSync(backup, programDir);
    } catch (restoreError) {
      const failure = Error(`换上新目录失败，旧目录也未能换回：${restoreError.message}`);
      /** @type {any} */ (failure).backup = backup;
      throw failure;
    }
    throw error;
  }
}
// 已经换上新版之后的失败：删掉新版、把旧目录换回来。成了才算恢复；没成要把旧目录留在哪里说清楚。
// 新版的进程（或它起的子进程）可能还占着目录：Windows 上删不掉、挪不动时报 EBUSY，等一会儿再试，
// 别把旧版丢在备份路径里就当回滚过了
async function restore(programDir, backup, log) {
  for (let i = 0; ; i++) {
    try {
      fs.rmSync(programDir, { recursive: true, force: true });
      fs.renameSync(backup, programDir);
      log("已回滚到旧目录（恢复成功）");
      return true;
    } catch (error) {
      if (i >= 40) {
        log(`回滚没成：${error.message}；旧目录留在 ${backup}，请手动换回`);
        return false;
      }
      await sleep(500);
    }
  }
}
// 探活失败：只收回这一轮启动的那棵树（言.exe 等着自带的 node，整棵都在它底下），等它真退再让 restore 动手。
// 不碰用户自己开的别的进程
async function stopLaunched(child, log) {
  const pid = child?.pid;
  if (!pid || (await gone(pid, 0))) return;
  log(`新版没有通过探活，先收回这一轮起的进程树（pid ${pid}）`);
  try {
    if (isWindows) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    else process.kill(pid, "SIGTERM");
  } catch {}
  if (!(await gone(pid, 15000))) log("这一轮起的进程没有退出，仍尝试回滚");
}
function launch(programDir) {
  const [command, args] = isWindows ? [path.join(programDir, "言.exe"), []] : ["/usr/bin/open", [path.join(programDir, "start.command")]];
  try {
    const child = spawn(command, args, { cwd: programDir, detached: true, stdio: "ignore", windowsHide: false });
    // 起不来也别把执行器带崩：失败路径上还等着记日志、退出
    child.on("error", () => {});
    child.unref();
    return child;
  } catch {
    return null;
  }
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
    // 旧目录此刻是什么样子：未动过 / 已经换上新版。恢复成功与否另由 restore() 说，不拿 backup 空不空猜
    phase = "untouched",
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
    phase = "swapped";
    log(`已换上 ${params.version}（整目录）`);
    if (params.noStart) {
      log("测试模式：不启动新版本");
      return;
    }
    const launched = launch(params.programDir);
    if (!(await started(params.port, params.version, 40000))) {
      // 先收回这一轮起的进程树、等它真退，再回滚：目录还被占着时删除与换回都会失败
      await stopLaunched(launched, log);
      throw Error("新版本没有起来");
    }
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
    const movedBackup = /** @type {any} */ (error).backup || backup;
    if (phase === "swapped" || movedBackup) {
      // 已经换过（或旧目录已经被挪开）：删新版、把旧目录换回来；恢复成了才拉起旧版，没成别在混装目录上再起一个
      if ((await restore(params.programDir, movedBackup, log)) && !params.noStart) launch(params.programDir);
    } else if (!params.noStart) {
      // 旧目录未动（解包、核版本、目录让不开这类失败）：旧版就在原地，把它拉起来，别把用户按在
      // 「更新没成，应用自己关掉了」这一步。旧桥接在回执之后才退，解包失败可能比它早，
      // 所以先等它走完——上面已经等过 90 秒的那一回不再等
      const down = bridgeGone || (!waited && (await gone(params.pid, 30000)));
      const entry = path.join(params.programDir, isWindows ? "言.exe" : "start.command");
      if (!down) log("旧桥接还开着，旧版本未动");
      else if (fs.existsSync(entry)) {
        launch(params.programDir);
        log("旧目录未动，已重新拉起旧版本");
      } else log(`旧目录里没有 ${path.basename(entry)}，请手动打开`);
    } else log("旧目录未动，测试模式不启动");
    process.exitCode = 1;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

module.exports = { extractZip, zipEntries, checkPackage, swap, restore, stopLaunched };
// 执行器自己的目录（一份临时 Node + 执行器与参数）由桥接下一次启动回收：Windows 上正在跑的 node.exe
// 删不掉自己，所以只在这里留一枚「已跑完」的记号；被强杀时没有记号，宁可留着也不误删（见 update.js 的 sweepInstallers）。
// 只作为主脚本时挂：测试 require 本文件取 extractZip 等函数，不能把记号写到仓库里。
if (require.main === module) {
  process.on("exit", () => {
    try {
      fs.writeFileSync(path.join(__dirname, "finished"), stamp(), "utf8");
    } catch {}
  });
  main();
}
