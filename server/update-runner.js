// 言 · 更新执行器：由桥接复制到临时目录、用一份临时 Node 起，等旧桥接退出后把新包换上去。
// 它不 require 项目里的任何文件：换到一半时，那些文件已经可能不在原处了。
// 参数是一份 JSON（argv[2] 指过去）：{ pid, port, programDir, zip, version, target, log, noStart }。
// 探活时顺带记下真正应答的桥接 pid：macOS 上 /usr/bin/open 立刻退出，桥接是 Terminal 另起的，
// 回滚要收的是那一个、要等的是原端口真空出来。日志写在存储根的 更新/更新日志.txt；整目录换不上就保留旧版，换上去之后失败的才回滚。
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const net = require("node:net");
const crypto = require("node:crypto");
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
// 探活失败：收回这一轮起的进程，等它们真退再让 restore 动手。
// 启动器（言.exe / open）可能早已退出：已退的不按旧 pid 去停——那一位可能已被系统复用给无关进程。
// 真正要收的是探活时见到的桥接 pid：macOS 上它是 Terminal 另起的，不是启动器本身
async function stopLaunched(child, log, extra = []) {
  const pids = new Set();
  // 启动器退没退看 ChildProcess 记下的退出码，不拿 pid 探活猜
  if (child && child.exitCode === null && child.signalCode === null && child.pid) pids.add(child.pid);
  for (const pid of extra) if (Number.isInteger(Number(pid)) && Number(pid) > 0) pids.add(Number(pid));
  pids.delete(process.pid);
  if (!pids.size) return;
  log(`新版没有通过探活，先收回这一轮起的进程（pid ${[...pids].join("、")}）`);
  const live = [];
  for (const pid of pids) if (!(await gone(pid, 0))) live.push(pid);
  for (const pid of live) signalPid(pid, false);
  let left = live;
  const end = Date.now() + 15000;
  while (left.length && Date.now() < end) {
    await sleep(300);
    left = [];
    for (const pid of live) if (!(await gone(pid, 0))) left.push(pid);
  }
  if (!left.length) return;
  log(`这些进程没有退出，强收：${left.join("、")}`);
  for (const pid of left) signalPid(pid, true);
  for (const pid of left) if (!(await gone(pid, 5000))) log(`pid ${pid} 仍未退出，仍尝试回滚`);
}
// 回滚之后把旧版拉起来、等它接管原端口：目录换回来了不等于应用回来了。
// 新版若还占着端口，旧版会在 server.js 的 EADDRINUSE 分支里直接退出
async function relaunchOld(params, log) {
  if (params.noStart) return false;
  if (!(await waitPortFree(params.port, 20000))) {
    log("原端口一直没有空出来，旧版本未能重新拉起，请手动打开");
    return false;
  }
  let version = "";
  try {
    version = String(JSON.parse(fs.readFileSync(path.join(params.programDir, "package.json"), "utf8")).version || "");
  } catch {}
  const child = launch(params.programDir);
  if (!child) {
    log("旧版本没能重新拉起，请手动打开");
    return false;
  }
  const seen = new Set(),
    up = await waitStarted(params.port, version, 40000, seen, Date.now());
  if (up) {
    log("旧版本已接管原端口");
    return true;
  }
  await stopLaunched(child, log, [...seen]);
  log("旧版本没有接管原端口，请手动打开");
  return false;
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
// 等一个 pid 真退。timeout 为 0 也要先查一次：已退的不该再被当成还在（原先的 while 一次也不跑）
async function gone(pid, timeout) {
  if (!pid) return true;
  const end = Date.now() + Math.max(0, Number(timeout) || 0);
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    if (Date.now() >= end) return false;
    await sleep(300);
  }
}
// 探一次桥接：能应答就交回它报的版本与 pid（旧版不认识 pid 字段，就没有）
/** @returns {Promise<Record<string, any>|null>} */
async function probeBridge(port, timeout = 1500) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/bootstrap`, { signal: AbortSignal.timeout(timeout) });
    if (!response.ok) return null;
    const info = await response.json();
    return info && typeof info === "object" ? info : null;
  } catch {
    return null;
  }
}
// 这一轮启动的凭据：执行器在安装目录里留一个一次性口令，桥接开机读走即删、在 /api/bootstrap 里报回来。
// 比启动时刻可靠——另一份言纵使同版、同一秒起，也拿不到这个口令。写不进去（目录只读等）才退回按启动时刻认
function ours(info, token, since) {
  if (!info || typeof info !== "object") return false;
  if (token) return info.launchToken === token;
  if (!since) return true;
  const at = Number(info.startedAt);
  // 旧版可能不报 startedAt：那时只能按版本认
  return Number.isFinite(at) ? at >= since - 2000 : true;
}
// 把口令留在安装目录里（新桥接开机读走即删）。写不成返回空串，这一轮退回按启动时刻认
function writeLaunchToken(programDir) {
  const token = crypto.randomBytes(16).toString("hex");
  try {
    fs.writeFileSync(path.join(programDir, ".yan-launch.json"), JSON.stringify({ token, at: Date.now() }), { mode: 0o600 });
    return token;
  } catch {
    return "";
  }
}
// 等版本对上的桥接站起来；见到的桥接 pid 都记进 seen，但只记本轮启动的那一个（迟到的另一份不进要收的名单）。
// 口令对得上、版本对不上的也算本轮启动的（那是我们自己拉起来的，回滚时要收掉），只是不算「起来了」。
// 不能只看启动器的 pid：macOS 的 /usr/bin/open 立刻退出，桥接是 Terminal 经 start.command 另起的，回滚时要收的是这一个
async function waitStarted(port, version, timeout, seen = new Set(), since = 0, token = "") {
  const end = Date.now() + timeout;
  for (;;) {
    const info = await probeBridge(port);
    if (ours(info, token, since)) {
      const pid = Number(info.pid);
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) seen.add(pid);
      if (!version || info.version === version) return info;
    }
    if (Date.now() >= end) return null;
    await sleep(500);
  }
}
// 端口真空出来没有：旧版要接管原端口，新版还占着的那一阵起不来（server.js 会因 EADDRINUSE 直接退出）
function portFree(port) {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.once("listening", () => server.close(() => resolve(true)));
    server.listen(port, "127.0.0.1");
  });
}
async function waitPortFree(port, timeout) {
  const end = Date.now() + timeout;
  for (;;) {
    if (await portFree(port)) return true;
    if (Date.now() >= end) return false;
    await sleep(300);
  }
}
function signalPid(pid, force) {
  if (isWindows) return void spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  try {
    process.kill(pid, force ? "SIGKILL" : "SIGTERM");
  } catch {}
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

// 只有换上新版且探活成功，才把这个目录标记为可以回收。凭据放在旁边，
// 即使递归删除已经删掉一部分（包括 package.json）也能在下次安全辨认。
function retireBackup(backup, programDir, log) {
  let version;
  try {
    version = JSON.parse(fs.readFileSync(path.join(backup, "package.json"), "utf8")).version;
  } catch {}
  try {
    fs.rmSync(backup, { recursive: true, force: true });
  } catch (error) {
    try {
      if (typeof version !== "string") throw Error("读不到旧版本");
      fs.writeFileSync(`${backup}.yan-retired`, JSON.stringify({ programDir: path.resolve(programDir), version }), { flag: "wx" });
      log(`旧目录暂时删不掉（${error.message}），下次启动时再清理`);
    } catch (markerError) {
      log(`旧目录未清理（${error.message}），也未登记自动清理（${markerError.message}）`);
    }
  }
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
    // 一次性口令先留在安装目录里，再拉起来：口令对不上的言，纵使版本与启动时刻都对，也不是这一轮启动的那一只
    const token = writeLaunchToken(params.programDir);
    if (!token) log("没能把启动凭据留在安装目录里，这一轮只能按版本与启动时刻认");
    const launched = launch(params.programDir),
      seen = new Set(),
      launchedAt = Date.now();
    if (!(await waitStarted(params.port, params.version, 40000, seen, launchedAt, token))) {
      // 先收回这一轮起的进程、等端口真空出来，再回滚：目录还被占着时删除与换回都会失败，
      // 旧版也会因原端口还被新版占着而起不来
      await stopLaunched(launched, log, [...seen]);
      await waitPortFree(params.port, 15000);
      throw Error("新版本没有起来");
    }
    log("新版本已起来");
    // 桥接开机已经读走并删掉了；它没能删就补一刀，别把口令留在安装目录里
    try {
      fs.rmSync(path.join(params.programDir, ".yan-launch.json"), { force: true });
    } catch {}
    if (backup) retireBackup(backup, params.programDir, log);
  } catch (error) {
    log(`更新失败：${error.message}`);
    const movedBackup = /** @type {any} */ (error).backup || backup;
    if (phase === "swapped" || movedBackup) {
      // 已经换过（或旧目录已经被挪开）：删新版、把旧目录换回来；恢复成了才拉起旧版，没成别在混装目录上再起一个
      if (await restore(params.programDir, movedBackup, log)) await relaunchOld(params, log);
    } else if (!params.noStart) {
      // 旧目录未动（解包、核版本、目录让不开这类失败）：旧版就在原地，把它拉起来，别把用户按在
      // 「更新没成，应用自己关掉了」这一步。旧桥接在回执之后才退，解包失败可能比它早，
      // 所以先等它走完——上面已经等过 90 秒的那一回不再等
      const down = bridgeGone || (!waited && (await gone(params.pid, 30000)));
      const entry = path.join(params.programDir, isWindows ? "言.exe" : "start.command");
      if (!down) log("旧桥接还开着，旧版本未动");
      else if (fs.existsSync(entry)) {
        log("旧目录未动，重新拉起旧版本");
        await relaunchOld(params, log);
      } else log(`旧目录里没有 ${path.basename(entry)}，请手动打开`);
    } else log("旧目录未动，测试模式不启动");
    process.exitCode = 1;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

module.exports = {
  retireBackup,
  extractZip,
  zipEntries,
  checkPackage,
  swap,
  restore,
  stopLaunched,
  gone,
  probeBridge,
  waitStarted,
  portFree,
  waitPortFree
};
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
