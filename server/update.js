// 言 · 更新：只认本仓库已正式发布的便携包，不跟踪源码分支。
// 检查只读 Releases/latest；下载把当前平台的 ZIP 收进存储根的 更新/；安装交给一份临时 Node 起的执行器（update-runner.js），
// 它等旧桥接退出后整目录换上（目录让不开时逐文件覆盖），失败回滚。
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { jsonRoute, requestSignal, onResponseSettled } = require("./http.js");
const { fetchPublicResponse } = require("./web.js");

const RELEASES = "https://github.com/Master-Norna/yan/releases";
const LATEST = "https://api.github.com/repos/Master-Norna/yan/releases/latest";
const MAX_ZIP = 300 * 1024 * 1024;
const DOWNLOAD_TIMEOUT = 15 * 60 * 1000;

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
// 程序目录：便携包内那份 Node 的上两级（Windows 是 言\node\node.exe，macOS 是 言/node/bin/node）。
// 从源码或系统 Node 跑时没有 言.exe / start.command，不给自动替换。
function programDirOf(execPath = process.execPath, platform = process.platform, exists = fs.existsSync) {
  try {
    if (platform === "win32") {
      if (path.basename(execPath).toLowerCase() !== "node.exe") return "";
      const dir = path.resolve(path.dirname(execPath), "..");
      return path.basename(dir) === "言" && exists(path.join(dir, "言.exe")) ? dir : "";
    }
    if (platform === "darwin") {
      if (path.basename(execPath) !== "node") return "";
      const dir = path.resolve(path.dirname(execPath), "..", "..");
      return exists(path.join(dir, "start.command")) ? dir : "";
    }
  } catch {}
  return "";
}
const inside = (child, parent) => {
  const from = path.resolve(parent),
    to = path.resolve(child);
  return to === from || to.startsWith(from.endsWith(path.sep) ? from : from + path.sep);
};
// 下载：先写 .part，完整了再改名；已有的同名包直接复用
async function downloadTo(url, file, signal) {
  const temp = `${file}.part`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return { file, bytes: fs.statSync(file).size, cached: true };
  const { response } = await fetchPublicResponse(url, { signal, timeout: DOWNLOAD_TIMEOUT });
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
    const head = Buffer.alloc(4);
    const fd = fs.openSync(temp, "r");
    try {
      fs.readSync(fd, head, 0, 4, 0);
    } finally {
      fs.closeSync(fd);
    }
    if (!head.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) throw Error("下载到的不是 ZIP 包");
    if (expected > 0 && bytes !== expected) throw Error("更新包没有下载完整");
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
  return { file, bytes, cached: false };
}
// 启动执行器：复制一份临时 Node（不占用将被替换的 node.exe），把执行器与参数写到同一临时目录
function launchInstaller({ programDir, zip, version, target, log, port }) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "yan-update-"));
  const node = path.join(temp, process.platform === "win32" ? "node.exe" : "node");
  fs.copyFileSync(process.execPath, node);
  if (process.platform !== "win32") fs.chmodSync(node, 0o755);
  fs.copyFileSync(path.join(__dirname, "update-runner.js"), path.join(temp, "runner.js"));
  const params = path.join(temp, "params.json");
  fs.writeFileSync(params, JSON.stringify({ pid: process.pid, port, programDir, zip, version, target, log }), "utf8");
  const child = spawn(node, [path.join(temp, "runner.js"), params], { cwd: temp, detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  return temp;
}

function routes({ version, port, storeRoot, busy }) {
  const updateDir = () => path.join(storeRoot(), "更新");
  const plan = body => {
    const wanted = releaseName(String(body?.version || "").trim());
    const file = path.join(updateDir(), wanted.name);
    if (!inside(file, updateDir())) throw Error("更新包的落点不对");
    return { ...wanted, file };
  };
  return {
    openRoutes: {
      "POST /api/update/check": jsonRoute(async (_body, _req, res) => {
        const { response } = await fetchPublicResponse(LATEST, {
          headers: { Accept: "application/vnd.github+json" },
          signal: requestSignal(res)
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => {});
          throw Error(`检查更新失败（${response.status}）`);
        }
        const chunks = [];
        let size = 0,
          truncated = false;
        if (response.body) {
          const reader = response.body.getReader();
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            if (size + value.length > 1024 * 1024) {
              truncated = true;
              await reader.cancel().catch(() => {});
              break;
            }
            chunks.push(value);
            size += value.length;
          }
        }
        if (truncated) throw Error("发布信息过长");
        return selectRelease(version, JSON.parse(Buffer.concat(chunks).toString("utf8")), process.platform, process.arch);
      })
    },
    routes: {
      "POST /api/update/download": jsonRoute(async (body, _req, res) => {
        const { name, url, file, version: clean } = plan(body);
        if (String(body?.url || "") !== url) throw Error("下载地址不对");
        const result = await downloadTo(url, file, requestSignal(res));
        return { ok: true, version: clean, name, file, bytes: result.bytes, cached: result.cached };
      }),
      "POST /api/update/install": jsonRoute(async (body, _req, res) => {
        const { file, version: clean, target } = plan(body);
        const blocked = busy();
        if (blocked) throw Error(blocked);
        const programDir = programDirOf();
        if (!programDir) throw Error("当前不是从便携包运行，请手动下载后替换");
        if (inside(storeRoot(), programDir)) throw Error("存储位置在程序目录里，不能自动替换");
        if (!fs.existsSync(file)) throw Error("更新包还没下载好");
        launchInstaller({
          programDir,
          zip: file,
          version: clean,
          target,
          port,
          log: path.join(updateDir(), "更新日志.txt")
        });
        // 回执写完再退出，页面才收得到「正在安装」；执行器那边等这个进程消失才动目录
        onResponseSettled(res, () => setTimeout(() => process.exit(0), 400));
        return { ok: true, message: "正在退出并安装" };
      })
    }
  };
}
module.exports = { routes, selectRelease, releaseName, programDirOf, downloadTo, versionParts };
