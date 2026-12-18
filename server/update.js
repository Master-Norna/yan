// 言 · 更新：只认本仓库已正式发布的便携包，不跟踪源码分支。
// 检查只读 Releases/latest；下载把当前平台的 ZIP 收进存储根的 更新/；安装交给一份临时 Node 起的执行器（update-runner.js），
// 它等旧桥接退出后整目录换上；目录让不开就保留旧版、提示关掉占用它的进程再试，换上去之后失败的才回滚。
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const { addAbortListener } = require("node:events");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { jsonRoute, requestSignal, onResponseSettled } = require("./http.js");
const { fetchAllowedHostResponse } = require("./web.js");

const RELEASES = "https://github.com/yan-systems/yan/releases";
const API = "https://api.github.com/repos/yan-systems/yan/releases";
const LATEST = `${API}/latest`;
// 更新只跟 GitHub 的这几处说话：发布信息在 api.github.com / github.com，下载由 github.com 重定向到发布包的 CDN。
// 重定向每一跳也都只许落在这张表里；地址都是写死的常量，不接用户给的网址，不必走带地址门禁的固定 IP 连接，
// 走 Node 默认的全局 agent（server.js 在 Node 24 上设了 setGlobalProxyFromEnv），开着系统代理或设了 HTTPS_PROXY 时能出网
const UPDATE_HOSTS = ["api.github.com", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];
const fetchUpdateResponse = (url, options) => fetchAllowedHostResponse(url, UPDATE_HOSTS, options);
const MAX_ZIP = 300 * 1024 * 1024;
const DOWNLOAD_TIMEOUT = 15 * 60 * 1000;
const ZIP_HEAD = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

function versionParts(value) {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(String(value || ""));
  return match ? match.slice(1).map(BigInt) : null;
}
function targetFor(platform, arch) {
  return platform === "win32" && arch === "x64" ? "win-x64" : platform === "darwin" && arch === "arm64" ? "mac-arm64" : "";
}
function selectRelease(current, release, platform, arch) {
  const installed = versionParts(current),
    latest = versionParts(release?.tag_name);
  if (!installed || !latest || release.draft !== false || release.prerelease !== false) throw Error("无法识别正式发布版本");
  const version = latest.join(".");
  const difference = latest.findIndex((part, i) => part !== installed[i]);
  if (difference < 0 || latest[difference] < installed[difference]) return { status: "current", version };
  const target = targetFor(platform, arch);
  if (!target) return { status: "unavailable", version };
  const name = `yan-${version}-${target}.zip`,
    url = `${RELEASES}/download/${release.tag_name}/${name}`;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const asset = assets.find(asset => asset?.name === name && asset.state === "uploaded" && asset.browser_download_url === url);
  return asset ? { status: "available", version, name, url } : { status: "unavailable", version };
}
// 包名定死：版本是数字三段、平台是本机这一种；地址也照这个拼，不从请求里学
function releaseName(version, platform = process.platform, arch = process.arch) {
  const parts = versionParts(version),
    target = targetFor(platform, arch);
  if (!parts || !target) throw Error("更新包的版本或平台不对");
  const clean = parts.join(".");
  return { version: clean, target, name: `yan-${clean}-${target}.zip`, url: `${RELEASES}/download/v${clean}/yan-${clean}-${target}.zip` };
}
// 程序目录：便携包内那份 Node 的上两级（Windows 是 <目录>\node\node.exe，macOS 是 <目录>/node/bin/node）。
// 认的是包内的布局——自带的 Node、启动器与 server.js 都在，而不是外层目录叫什么：解压后把文件夹改个名照样能更新。
// 从源码或系统 Node 跑时，Node 不在 package 的 node/ 下、也没有 言.exe / start.command，不给自动替换。
function programDirOf(execPath = process.execPath, platform = process.platform, exists = fs.existsSync) {
  try {
    if (platform === "win32") {
      if (path.basename(execPath).toLowerCase() !== "node.exe") return "";
      const dir = path.resolve(path.dirname(execPath), "..");
      // Node 必须正是这个目录自带的 node\node.exe：系统装在 Program Files\nodejs 的那份不算
      if (path.resolve(execPath) !== path.join(dir, "node", "node.exe")) return "";
      return exists(path.join(dir, "言.exe")) && exists(path.join(dir, "server.js")) ? dir : "";
    }
    if (platform === "darwin") {
      if (path.basename(execPath) !== "node") return "";
      const dir = path.resolve(path.dirname(execPath), "..", "..");
      if (path.resolve(execPath) !== path.join(dir, "node", "bin", "node")) return "";
      return exists(path.join(dir, "start.command")) && exists(path.join(dir, "server.js")) ? dir : "";
    }
  } catch {}
  return "";
}
// 路径目前的真实拼写：从整条路往上找第一段存在的祖先，换成真实路径再接回尚不存在的尾巴。
// 目录联接、符号链接指回程序目录的存储根，不能因为字面在路上就当成外置。
function realPathTail(file) {
  const tail = [];
  for (let at = path.resolve(file); ; ) {
    try {
      return path.join(fs.realpathSync.native(at), ...tail);
    } catch {
      const up = path.dirname(at);
      if (up === at) return path.resolve(file);
      tail.unshift(path.basename(at));
      at = up;
    }
  }
}
// 更新执行器留下的一次性启动口令（程序目录里的 .yan-launch.json）：由它拉起的那一只桥接开机读走即删，
// 在 /api/bootstrap 里报回去，执行器据此认出「哪一份言是这一轮启动的」。读不到、读坏了都当作没有
function takeLaunchToken(dir = "") {
  if (!dir) return "";
  const file = path.join(dir, ".yan-launch.json");
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return "";
  }
  try {
    fs.rmSync(file, { force: true });
  } catch {}
  return typeof data?.token === "string" ? data.token : "";
}
// 路径比较按平台语义：Windows 大小写不敏感（C:\Apps\言 与 C:\apps\言 是同一处），POSIX 仍逐字。
const pathKey = value => (process.platform === "win32" ? value.toLowerCase() : value);
// 包含判定按平台语义，不拿 resolve 后的字符串逐字比：逐字比会把同一个根判成「在外」，更新时就敢把含存储根的旧程序目录整个移走。
const inside = (child, parent) => {
  const from = realPathTail(parent),
    to = realPathTail(child),
    rel = path.relative(pathKey(from), pathKey(to));
  return !rel || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
// 发布信息（Release 的 JSON）有大小上限，过了一律不认
async function readReleaseJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error("发布信息为空");
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (size + value.length > 1024 * 1024) {
      await reader.cancel().catch(() => {});
      throw Error("发布信息过长");
    }
    chunks.push(value);
    size += value.length;
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Error("发布信息读不出来");
  }
}
// 要装的那一版里这个包应有的 SHA-256：GitHub 给每个上传的资产算好了 digest，与发布信息同一条 TLS 回来。
// 只从服务端取，不认页面回传的——页面说这份包是什么，是它自己的事
async function releaseDigest(version, name, url, signal) {
  const { response } = await fetchUpdateResponse(`${API}/tags/v${version}`, {
    headers: { Accept: "application/vnd.github+json" },
    signal
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw Error(`取更新包的校验值失败（${response.status}）`);
  }
  const release = await readReleaseJson(response),
    assets = Array.isArray(release?.assets) ? release.assets : [],
    asset = assets.find(item => item?.name === name && item.state === "uploaded" && item.browser_download_url === url),
    digest = typeof asset?.digest === "string" ? /^sha256:([0-9a-f]{64})$/.exec(asset.digest) : null;
  if (!digest) throw Error("发布信息里没有这个更新包的校验值，请手动下载");
  return digest[1];
}
async function sha256Of(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}
const digestRecord = file => `${file}.sha256`;
// 下载核过的摘要就地记一笔：安装那一步离下载可能隔了几小时，只按「更新/里有个同名文件」认包不够。
// 记录跟包放在一处；写不成也不挡下载（安装时会照发布信息再取一次）
function rememberDigest(file, digest) {
  if (!/^[0-9a-f]{64}$/.test(String(digest || ""))) return;
  const temp = `${digestRecord(file)}.part-${process.pid}`;
  try {
    fs.writeFileSync(temp, `${digest}\n`);
    fs.renameSync(temp, digestRecord(file));
  } catch {
    try {
      fs.rmSync(temp, { force: true });
    } catch {}
  }
}
// 手里这一份对不对：ZIP 头、长度、发布方给的 SHA-256。缓存里翻出来的也照这套判，不看「文件在、非空」就复用
async function verifyPackage(file, { expected = 0, digest = "" } = {}) {
  const head = Buffer.alloc(4),
    fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, head, 0, 4, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (!head.equals(ZIP_HEAD)) throw Error("下载到的不是 ZIP 包");
  const bytes = fs.statSync(file).size;
  if (expected > 0 && bytes !== expected) throw Error("更新包没有下载完整");
  if (digest && (await sha256Of(file)) !== digest) throw Error("更新包与发布时的校验值不符");
  return bytes;
}
// 缓存：核得过才复用；核不过就删掉，让下面重新下一份（不把坏掉的包一直留在那儿）
async function reusablePackage(file, digest) {
  if (!fs.existsSync(file) || !fs.statSync(file).size) return 0;
  try {
    return await verifyPackage(file, { digest });
  } catch {
    fs.rmSync(file, { force: true });
    fs.rmSync(digestRecord(file), { force: true });
    return 0;
  }
}
// 安装前再核一次：必须与发布信息里那一版应得的摘要一致。
// 摘要以发布信息为准：下载时的记录与包放在同一处，能改包的人也能改那份记录，它只挡「意外损坏」这类事；
// 取不到发布信息（离线）才退回这份记录——旧版本下下来的包本来也只有它。
// 对不上就删包，页面重新下载即可。
/** @param {string} file @param {{ refetch?: () => Promise<string> }} [options] @returns {Promise<{ bytes: number, digest: string }>} */
async function verifyInstalledPackage(file, { refetch } = {}) {
  let digest = "",
    refused = null;
  if (typeof refetch === "function") {
    try {
      digest = String((await refetch()) || "");
    } catch (error) {
      refused = error; // 取不到发布信息（离线、限流）：下面退回下载时的记录
    }
  }
  if (!/^[0-9a-f]{64}$/.test(digest)) {
    try {
      digest = fs.readFileSync(digestRecord(file), "utf8").trim();
    } catch {}
  }
  if (!/^[0-9a-f]{64}$/.test(digest)) throw refused || Error("更新包缺少下载时核对过的校验值，请重新下载");
  try {
    const bytes = await verifyPackage(file, { digest });
    rememberDigest(file, digest);
    return { bytes, digest };
  } catch (error) {
    fs.rmSync(file, { force: true });
    fs.rmSync(digestRecord(file), { force: true });
    throw Error(`${error.message}，已删除，请重新下载`);
  }
}
// 同一目标的下载排队：两页同时点「下载更新」，后一路等前一路落定，再核缓存、复用已验好的那份；
// 不各自写同一个 .part——先落定的把它改名走了，另一路核验时就 ENOENT，报一句「下载失败」
/** @type {Map<string, Promise<any>>} */
const packageQueues = new Map();
async function downloadTo(url, file, signal, digest = "", fetchImpl = fetchUpdateResponse) {
  signal?.throwIfAborted();
  const previous = packageQueues.get(file);
  let stopWaiting;
  const cancelled =
    previous && signal
      ? new Promise((_, reject) => {
          stopWaiting = addAbortListener(signal, () => reject(signal.reason));
        })
      : null;
  const run = (previous || Promise.resolve()).then(() => {
      stopWaiting?.[Symbol.dispose]();
      return downloadOne(url, file, signal, digest, fetchImpl);
    }),
    guard = run.catch(() => {});
  packageQueues.set(file, guard);
  void guard.then(() => {
    if (packageQueues.get(file) === guard) packageQueues.delete(file);
  });
  // 取消只提前回绝调用者；队尾仍等前一路落定，不让第三路越过去。
  return cancelled ? Promise.race([run, cancelled]) : run;
}
// 下载：先写一个只属于这一路的临时文件，完整了再改名；缓存里已有的一份也要核过才复用。
// 取消一路只删自己的那一份，不碰别人的
async function downloadOne(url, file, signal, digest, fetchImpl) {
  signal?.throwIfAborted();
  const temp = `${file}.part-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const cached = await reusablePackage(file, digest);
  signal?.throwIfAborted();
  if (cached) {
    rememberDigest(file, digest);
    return { file, bytes: cached, cached: true };
  }
  const { response } = await fetchImpl(url, { signal, timeout: DOWNLOAD_TIMEOUT });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw Error(`下载更新失败（${response.status}）`);
  }
  const expected = Number(response.headers.get("content-length") || 0);
  if (expected > MAX_ZIP) {
    await response.body?.cancel().catch(() => {});
    throw Error("更新包超过大小上限");
  }
  let bytes = 0;
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > MAX_ZIP) return callback(Error("更新包超过大小上限"));
      callback(null, chunk);
    }
  });
  try {
    await pipeline(Readable.fromWeb(response.body), meter, fs.createWriteStream(temp));
    const written = await verifyPackage(temp, { expected, digest });
    if (!written) throw Error("更新包是空的");
    fs.renameSync(temp, file);
    rememberDigest(file, digest);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
  return { file, bytes, cached: false };
}
// 起一个后台进程，并把「起不来」当场判出来：spawn 失败（ENOENT、EMFILE 这类）不抛，是在下一次事件循环里
// 发一个 'error'；只看 pid 拿不到原因，不接 'error' 又会变成 uncaughtException（server.js 只打印、不拦退出）。
// 等这两件事里先来的那一个：'spawn' 表示起来了，'error' 表示没起来。
async function spawnDetached(command, args, options) {
  const child = spawn(command, args, options),
    failure = await new Promise(resolve => {
      child.once("error", resolve);
      child.once("spawn", () => resolve(null));
    });
  if (failure) throw failure;
  return child;
}
// 把要装的包拷进执行器自己的目录，核这份拷贝：此后解包读的就是它，不再回去读存储根里那份。
// 只把原路径写进参数的话，从核完到执行器打开它之间，那份包还能被换掉（见复审）
async function stagePackage(zip, digest, dir) {
  const staged = path.join(dir, "update.zip");
  fs.copyFileSync(zip, staged);
  if (/^[0-9a-f]{64}$/.test(String(digest || "")) && (await sha256Of(staged)) !== digest) {
    fs.rmSync(staged, { force: true });
    throw Error("更新包在安装前被改动");
  }
  return staged;
}
// 启动执行器：复制一份临时 Node（不占用将被替换的 node.exe），把执行器与参数写到同一临时目录。
// 更新包也先拷进这份私有目录，核过摘要再交给执行器解包：核的是哪一份，装的就是哪一份。
// 只把原来的路径写进参数的话，从核完到执行器打开它之间，那份包还能被换掉（见复审）。
// 起不来（副本拷不过去、或 spawn 报错）就收掉临时目录、把错交出去，路由据此回 400 且不退出——
// 照旧回「正在退出并安装」再 exit 的话，应用消失、版本没变，也没有执行器去回滚。
async function launchInstaller(
  { programDir, zip, digest, version, target, log, port },
  { runtime = process.execPath, beforeSpawn = () => {} } = {}
) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "yan-update-"));
  try {
    const node = path.join(temp, process.platform === "win32" ? "node.exe" : "node");
    fs.copyFileSync(runtime, node);
    if (process.platform !== "win32") fs.chmodSync(node, 0o755);
    fs.copyFileSync(path.join(__dirname, "update-runner.js"), path.join(temp, "runner.js"));
    // 拷进来、当场核这份拷贝：此后执行器读的就是它，不再回去读存储根里的原件
    const staged = await stagePackage(zip, digest, temp);
    const params = path.join(temp, "params.json");
    fs.writeFileSync(params, JSON.stringify({ pid: process.pid, port, programDir, zip: staged, version, target, log }), "utf8");
    beforeSpawn();
    const child = await spawnDetached(node, [path.join(temp, "runner.js"), params], {
      cwd: temp,
      detached: true,
      stdio: "ignore",
      windowsHide: true
    });
    // 起来之后万一再报错：进更新日志（spawnDetached 挂着的监听已接住，不会成 uncaughtException）
    child.once("error", error => {
      try {
        fs.appendFileSync(log, `执行器出错：${error.message}\n`);
      } catch {}
    });
    child.unref();
    return temp;
  } catch (error) {
    // 这一份临时目录（含近 90 MB 的 Node 副本）没有 finished 记号，下次启动的清扫不收，只能当场收
    try {
      fs.rmSync(temp, { recursive: true, force: true });
    } catch {}
    throw Error(`更新执行器起不来：${error.message}`);
  }
}
// 执行器跑完后会在自己的目录里留一枚 finished 记号；它跑在临时目录里、还带着一份 Node（Windows 上近 90 MB）。
// 正在跑时删不掉自己（node.exe 被占用），由下一次启动按记号回收：只认本应用建的那批目录，
// 没记号的（可能还在跑、或被强杀）不动，别的临时文件也不碰。
function sweepInstallers(base = os.tmpdir()) {
  let entries;
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return 0;
  }
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("yan-update-")) continue;
    const dir = path.join(base, entry.name);
    try {
      if (!fs.existsSync(path.join(dir, "finished"))) continue;
      fs.rmSync(dir, { recursive: true, force: true });
      removed += 1;
    } catch {}
  }
  return removed;
}

// 下载更新时先写 `${file}.part-<pid>-<时间戳>-<随机>`，整份到了才改名。桥接在下载途中被强杀
// （Ctrl+C、任务管理器、便携包自退）就把它留在了 更新/ 里——单份最大 300 MB，还会随换根一并拷到新处。
// 下一次启动收一遍：只认本模块起的名字，且放过一天以上的，正在下的那一路不会被扫掉。
const PART_ALIVE_MS = 24 * 60 * 60 * 1000;
// 与 releaseName 和 downloadOne 一致。随机数转 36 进制后截取至多六位，也可能不足六位（值为 0 时为空）。
const PART_PACKAGE =
  /^yan-(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-(?:win-x64|mac-arm64)\.zip\.part-[1-9]\d*-[0-9a-z]+-[0-9a-z]{0,6}$/;
// rememberDigest 写摘要也先写临时名 `${file}.sha256.part-<pid>` 再改名；恰在两步之间被强杀同样会留下它
const PART_DIGEST = /^yan-(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-(?:win-x64|mac-arm64)\.zip\.sha256\.part-[1-9]\d*$/;
function sweepPartialPackages(dir, now = Date.now()) {
  return sweepPackageFiles(dir, (name, stat) => (PART_PACKAGE.test(name) || PART_DIGEST.test(name)) && now - stat.mtimeMs >= PART_ALIVE_MS);
}
// 旧版下载包只在启动时收，留当天的包给可能还打开的另一份便携版。
const RETIRED_PACKAGE = /^yan-([0-9]+\.[0-9]+\.[0-9]+)-(?:win-x64|mac-arm64)\.zip(?:\.sha256)?$/;
function sweepOldPackages(dir, version, now = Date.now()) {
  if (!versionParts(version)) return 0;
  return sweepPackageFiles(dir, (name, stat) => {
    const match = RETIRED_PACKAGE.exec(name);
    return match && olderVersion(match[1], version) && now - stat.mtimeMs >= PART_ALIVE_MS;
  });
}
function sweepPackageFiles(dir, isRetired) {
  let names;
  try {
    // readdirSync 跟着目录联接/符号链接读；别先用 lstat 判目录，那会把链接当非目录、清扫整段失效
    names = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || !isRetired(name, stat)) continue;
      fs.unlinkSync(file);
      removed += 1;
    } catch {}
  }
  return removed;
}

// 旧目录比当前版本低吗：只比数字三段，缺一段或认不出的都算「不低」（宁可不删）
function olderVersion(value, current) {
  const older = versionParts(value),
    mine = versionParts(current);
  if (!older || !mine) return false;
  const difference = older.findIndex((part, index) => part !== mine[index]);
  return difference >= 0 && older[difference] < mine[difference];
}
// 换上新版之后删不掉的旧目录（`<程序目录>.old-<时间戳>`，就在程序目录旁边）由下一次启动收：
// 只认执行器在换装成功后留下的专用凭据；不靠命名和 package.json 猜测旁边哪个用户目录能删。
// 旧版本还必须低于当前版本；没有凭据的历史目录保留。
// 这一回仍删不掉就跳过，下次启动再试。
function sweepOldPrograms(programDir, version) {
  if (!programDir || !versionParts(version)) return 0;
  const base = path.dirname(programDir),
    prefix = `${path.basename(programDir)}.old-`;
  let entries;
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return 0;
  }
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix) || !/^\d+$/.test(entry.name.slice(prefix.length))) continue;
    const dir = path.join(base, entry.name);
    const marker = `${dir}.yan-retired`;
    try {
      const info = fs.lstatSync(marker);
      if (!info.isFile() || info.size > 8192) continue;
      const retired = JSON.parse(fs.readFileSync(marker, "utf8"));
      // 凭据里的程序目录可能是从另一种大小写拼写启动时写下的（process.execPath 保留启动拼写），按平台口径比
      if (
        typeof retired?.programDir !== "string" ||
        pathKey(retired.programDir) !== pathKey(path.resolve(programDir)) ||
        !olderVersion(retired.version, version)
      )
        continue;
    } catch {
      continue;
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      removed += 1;
    } catch {
      continue;
    }
    try {
      fs.unlinkSync(marker);
    } catch {}
  }
  return removed;
}

function routes({ version, port, storeRoot, busy, findProgramDir = programDirOf }) {
  // 上一回更新留下的执行器目录：这一次启动时收掉
  sweepInstallers();
  // 上一回更新删不掉的旧程序目录：这一次启动时再收一遍
  sweepOldPrograms(findProgramDir(), version);
  const updateDir = (root = storeRoot()) => path.join(root, "更新");
  // 上一回更新没下完的残件：这一次启动时收掉（放过一天以上的，正在下的那一路不受影响）
  sweepPartialPackages(updateDir());
  sweepOldPackages(updateDir(), version);
  const plan = (body, root = storeRoot()) => {
    const wanted = releaseName(String(body?.version || "").trim());
    const dir = updateDir(root),
      file = path.join(dir, wanted.name);
    if (!inside(file, dir)) throw Error("更新包的落点不对");
    return { ...wanted, file };
  };
  let installing = false;
  return {
    openRoutes: {
      "POST /api/update/check": jsonRoute(async (_body, _req, res) => {
        const { response } = await fetchUpdateResponse(LATEST, {
          headers: { Accept: "application/vnd.github+json" },
          signal: requestSignal(res)
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          throw Error(`检查更新失败（${response.status}）`);
        }
        return selectRelease(version, await readReleaseJson(response), process.platform, process.arch);
      })
    },
    routes: {
      "POST /api/update/download": jsonRoute(async (body, _req, res) => {
        const { name, url, file, version: clean } = plan(body);
        if (String(body?.url || "") !== url) throw Error("下载地址不对");
        // 校验值由服务端按要装的这一版去发布信息里取，别让页面带一个过来
        const digest = await releaseDigest(clean, name, url, requestSignal(res));
        const result = await downloadTo(url, file, requestSignal(res), digest);
        return { ok: true, version: clean, name, file, bytes: result.bytes, cached: result.cached };
      }),
      "POST /api/update/install": jsonRoute(async (body, _req, res) => {
        if (installing) throw Error("正在安装更新，请稍候");
        const root = storeRoot(),
          signal = requestSignal(res),
          { file, version: clean, name, url, target } = plan(body, root),
          programDir = findProgramDir();
        // 查发布信息和验包都会让出事件循环。真正交给执行器前仍得认同一个根，且没有新起的作业。
        const assertReady = () => {
          signal.throwIfAborted();
          const blocked = busy();
          if (blocked) throw Error(blocked);
          if (storeRoot() !== root) throw Error("存储位置已变化，请重新检查更新");
          if (!programDir) throw Error("当前不是从便携包运行，请手动下载后替换");
          if (inside(root, programDir)) throw Error("存储位置在程序目录里，不能自动替换");
        };
        assertReady();
        if (!fs.existsSync(file)) throw Error("更新包还没下载好");
        installing = true;
        try {
          // 安装与下载可能隔了几小时：照发布信息里那一版应得的摘要再核一次；离线仍能用已记的摘要。
          const { digest } = await verifyInstalledPackage(file, { refetch: () => releaseDigest(clean, name, url, signal) });
          assertReady();
          await launchInstaller(
            { programDir, zip: file, digest, version: clean, target, port, log: path.join(updateDir(root), "更新日志.txt") },
            { beforeSpawn: assertReady }
          );
        } catch (error) {
          installing = false;
          throw error;
        }
        // 回执写完再退出，页面才收得到「正在安装」；执行器那边等这个进程消失才动目录
        onResponseSettled(res, () => setTimeout(() => process.exit(0), 400));
        return { ok: true, message: "正在退出并安装" };
      })
    }
  };
}
module.exports = {
  routes,
  selectRelease,
  releaseName,
  programDirOf,
  takeLaunchToken,
  downloadTo,
  launchInstaller,
  stagePackage,
  spawnDetached,
  verifyPackage,
  verifyInstalledPackage,
  reusablePackage,
  versionParts,
  sweepInstallers,
  sweepOldPrograms,
  sweepPartialPackages,
  sweepOldPackages,
  inside
};
