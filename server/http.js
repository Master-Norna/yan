// 言 · 桥接各接口共用的几件：回 JSON、读 JSON、收直传的原件、原子写盘、读盘上的 JSON 与算文件指纹，以及把「读请求体 → 办事 → 出错回 400」收成一处的 jsonRoute
// 纯工具，不持状态；server.js 与 server/ 下各模块直接 require
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { openPath } = require("./platform.js");

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  res.end(body);
}
// 总线外层与模型对话的 JSON 上限。
const LARGE_REQUEST_LIMIT = 32 * 1024 * 1024;
// 请求体上限默认 16 MB：桥接就在本机，绝大多数接口带的是几句交代，整份读进内存再 JSON.parse 的那一下是同步的，
// 上限越大越容易被一份离谱的请求体卡住事件循环。确需大载荷的路由（存对话、写文件）在注册时显式放宽。
function readJson(req, limit = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let rejected = false;
    req.on("data", chunk => {
      if (rejected) return;
      size += chunk.length;
      if (size > limit) {
        rejected = true;
        reject(Error("请求内容过大"));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => {
      if (rejected) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(Error("请求 JSON 无效"));
      }
    });
    req.on("error", reject);
  });
}
// 出错时回给页面的那句话：取 message，截到 limit 字
function errorText(error, limit = 500) {
  return String(error?.message || error).slice(0, limit);
}
// 接口的常见形状：读请求体，办完回 200 与结果；中途抛错就回 400，那句话由 describe 定（各模块的前缀、截断长度不同）。
// handle(body, req, res) 返回的值即响应；自己写了响应（别的状态码、流）就返回 undefined；limit 是请求体上限，缺省同 readJson（16 MB）
// 对方在响应写出之前走了（页面点停止、断线；走总线时是 BusResponse 被 destroy）：接口据此放弃还没开始的事，如排队等锁
function requestSignal(res) {
  const abort = new AbortController();
  if (res.destroyed && !res.writableEnded) abort.abort();
  else
    res.on("close", () => {
      if (!res.writableEnded) abort.abort();
    });
  return abort.signal;
}
// finish 只表示桥接写完响应，不保证页面已处理；close 先到时则肯定不能把本次回报算作送完。
function onResponseSettled(res, settle) {
  let settled = false;
  const done = finished => {
    if (settled) return;
    settled = true;
    res.removeListener("finish", finish);
    res.removeListener("close", close);
    settle(finished);
  };
  const finish = () => done(true),
    close = () => done(res.writableFinished === true);
  res.once("finish", finish);
  res.once("close", close);
  if (res.writableFinished) finish();
  else if (res.destroyed) close();
}
// 桥接日志每行打头的时刻
const stamp = () => new Date().toLocaleTimeString("zh-CN", { hour12: false });
// Host 头是不是本机的这个端口：防 DNS 重绑定——恶意域名解析到 127.0.0.1 后，它的页面对桥接发的是「同源」请求，
// GET 不带 Origin，只看 Origin 就会被当成本机脚本放行（卷宗的取件接口能读到任意路径）。
// http 的默认端口按 RFC 在 Host 里省略（浏览器发 `127.0.0.1` 而不是 `127.0.0.1:80`），
// 所以端口是 80 时也认不带端口的那两个主机名——与 trustedWorkRequest 认默认端口同一口径。
// 别的端口不能省：省了就等于「本机任意端口的页面都算本站」
function hostMatchesPort(host, port) {
  const value = String(host || "").toLowerCase(),
    target = Number(port);
  if (value === `127.0.0.1:${target}` || value === `localhost:${target}`) return true;
  return target === 80 && (value === "127.0.0.1" || value === "localhost");
}
function jsonRoute(handle, describe = errorText, limit = undefined) {
  return async (req, res) => {
    try {
      const data = await handle(await readJson(req, limit), req, res);
      if (data !== undefined && !res.writableEnded && !res.destroyed) sendJson(res, 200, data);
    } catch (error) {
      // 出错时除了那句话，还可捎带一段结构化说明（error.detail）：如 private —— 撞的是「本机或内网地址」那道门，
      // 页面据此决定要不要交审查、准了再带上 allowPrivate 重发（见 server/web.js 的 privateRefusal）
      const detail = error && typeof error.detail === "object" && error.detail ? error.detail : {};
      if (!res.headersSent) sendJson(res, 400, { error: describe(error), ...detail });
      else res.end();
    }
  };
}
// 原件直传：请求体头一段是 JSON 的说明（多长写在网址的 head= 里），紧跟原件的字节（页面的 bridgeUpload 这样送）。
// 说明读完交给 place，由它核过、定下写进哪个临时文件；其余的字节边收边写，不在内存里攒整份——几百 MB 的原件，
// 先前编成 data: URL 拼进 JSON，页面与桥接两头各要托住几整份。原件超过 limit 即作罢；出错都删掉写了一半的
/** @param {import("node:http").IncomingMessage} req @param {number} limit @param {(head: any) => string | Promise<string>} place */
async function receiveUpload(req, limit, place) {
  const headLength = Number(new URL(req.url || "", "http://127.0.0.1").searchParams.get("head"));
  if (!Number.isInteger(headLength) || headLength <= 0 || headLength > 16 * 1024 * 1024) throw Error("上传缺少说明");
  let head = Buffer.alloc(0),
    size = 0,
    temp = "",
    /** @type {import("node:fs/promises").FileHandle | null} */
    out = null,
    meta;
  try {
    for await (const chunk of req) {
      let rest = chunk;
      if (!temp) {
        const need = headLength - head.length;
        head = Buffer.concat([head, rest.subarray(0, need)]);
        rest = rest.subarray(need);
        if (head.length < headLength) continue;
        try {
          meta = JSON.parse(head.toString("utf8"));
        } catch {
          throw Error("上传的说明不是 JSON");
        }
        temp = await place(meta);
        out = await fs.promises.open(temp, "wx");
      }
      size += rest.length;
      if (size > limit) throw Object.assign(Error("请求内容过大"), { tooLarge: true });
      // FileHandle.write 可以短写，必须把这一块的剩余字节补全才能确认收到了 size 字节。
      for (let offset = 0; offset < rest.length; ) {
        const { bytesWritten } = await out.write(rest, offset, rest.length - offset);
        if (!bytesWritten) throw Error("上传原件写盘没有进展");
        offset += bytesWritten;
      }
    }
    if (!out) throw Error("上传的内容不完整");
    await out.close();
    return { head: meta, file: temp, bytes: size };
  } catch (error) {
    await out?.close().catch(() => {});
    if (out && temp) fs.rmSync(temp, { force: true });
    if (error.tooLarge) req.destroy();
    throw error;
  }
}
// 临时文件换成正本。Windows 上目标文件被索引器或杀毒程序短暂打开时，替换遇 EPERM / EACCES / EBUSY 时：
// 等几个很短的间隔再试同一份临时文件；永久错误仍原样交给调用方
function replaceFile(temp, file) {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; ; attempt++)
    try {
      fs.renameSync(temp, file);
      return;
    } catch (error) {
      if (attempt >= 3 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      Atomics.wait(wait, 0, 0, 15 * 2 ** attempt);
    }
}
// 临时文件名里那一小串：进程号、时刻加几位随机，同一刻几处同写也不撞；不作机密
function uniqueStamp() {
  return `${process.pid}.${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
// 先写临时文件再改名：写临时文件时中断，不会把正本截成半截。关键提交可先刷稳临时文件，
// 但各平台的目录改名持久性仍不同，不能承诺断电后一定保留这次提交。
// mode 只给 POSIX 用：带秘密的落盘（配置、配置备份、登录凭证）传 0o600，别照 umask 给同机其他用户留一份；
// Windows 没有这套权限位，传了也不生效
function writeAtomic(file, data, durable = false, mode = 0) {
  const temp = `${file}.${uniqueStamp()}.tmp`;
  try {
    fs.writeFileSync(temp, data, {
      encoding: typeof data === "string" ? "utf8" : undefined,
      flush: durable,
      ...(mode ? { mode } : {})
    });
    replaceFile(temp, file);
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true });
    } catch {}
    throw error;
  }
}

// 交给页面看的文件（卷宗、附件原件）：类型按扩展名定。网页、脚本一律当纯文本——文件是模型写的或随手拖进来的，
// 若以本站源头当网页打开，脚本便能读到页面的 localStorage；再加 CSP: sandbox 兜底。
// SVG 按图送（卷宗的缩略图、预览要画得出来）：放进 <img> 里脚本本就不跑，直接打开时 CSP: sandbox 也不许它跑
const FILE_MIME = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  ico: "image/x-icon",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  zip: "application/zip",
  json: "application/json; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  weba: "audio/webm",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  ogv: "video/ogg",
  mov: "video/quicktime",
  mkv: "video/x-matroska"
};
function fileMime(name) {
  const extension = String(name || "")
    .split(".")
    .pop()
    .toLowerCase();
  if (["html", "htm", "xml", "js", "mjs", "cjs"].includes(extension)) return "text/plain; charset=utf-8";
  return FILE_MIME[extension] || "application/octet-stream";
}
// 送出一件文件：带 Range（音视频拖进度条只取那一段），?download 时让浏览器另存
async function sendFile(
  req,
  res,
  file,
  { name, download = false, maxBytes = Infinity, headers = {}, handle = /** @type {import("node:fs/promises").FileHandle|null} */ (null) }
) {
  let source;
  try {
    const stat = await (handle ? handle.stat() : fs.promises.stat(file)).catch(() => null);
    if (!stat?.isFile()) throw Error("文件不存在");
    if (stat.size > maxBytes) throw Error("文件超出大小限制");
    const size = stat.size,
      range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ""));
    let start = 0,
      end = size - 1;
    // Range 只对 GET 有意义；空文件上的任何有效字节范围都不可满足。
    const partial = req.method === "GET" && Boolean(range && (range[1] || range[2]));
    if (partial && range) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(Number(range[2]), size - 1);
      } else start = Math.max(0, size - Number(range[2]));
      if (start > end) {
        res.writeHead(416, { "Content-Range": `bytes */${size}` });
        return res.end();
      }
    }
    res.writeHead(partial ? 206 : 200, {
      "Content-Type": fileMime(name),
      "Content-Length": size ? end - start + 1 : 0,
      "Accept-Ranges": "bytes",
      ...(partial ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
      "Cache-Control": "no-cache",
      "Last-Modified": stat.mtime.toUTCString(),
      // 秒级不够：同一秒里改成长短一样的内容，Last-Modified 与 Content-Length 都看不出（预览的抽取缓存据此判原件改没改）。
      // 弱 ETag 正好担这件事——只判「还是不是同一份」，不逐字节校验
      ETag: `W/"${size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`,
      "Content-Security-Policy": "sandbox",
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(name)}`,
      ...headers
    });
    if (req.method === "HEAD" || !size) return res.end();
    // 读到一半文件没了（预览途中被删、被移走）：头已发出，只能掐断这条连接，不然页面那头一直等着
    if (res.destroyed) return;
    source = handle ? handle.createReadStream({ start, end }) : fs.createReadStream(file, { start, end });
    pipeToResponse(source, res);
  } finally {
    // 预览可交进已核验的句柄；起流后由流关闭，HEAD、空文件与失败由这里关闭。
    if (!source) await handle?.close();
  }
}

// 交给系统的默认程序打开一件文件（预览认不得、或只抽得出结构时，看原样）。
// 可执行的一类不开：对它们「打开」就是运行，而文件常是模型写的或随手拖进来的。
// 解释器脚本也算：Windows 上 .py / .pyw / .pyc / .pyo / .pyz / .pyzw 的默认打开就是 py.exe / pyw.exe，
// 装了 Node 并登记了关联的机器上 .mjs / .cjs 同样点开即运行；.msc 走 mmc，.application 是 ClickOnce 安装清单
const RUNNABLE = new Set([
  "exe",
  "com",
  "bat",
  "cmd",
  "msi",
  "ps1",
  "vbs",
  "vbe",
  "js",
  "jse",
  "wsf",
  "wsh",
  "hta",
  "scr",
  "pif",
  "lnk",
  "cpl",
  "reg",
  "jar",
  "py",
  "pyw",
  "pyc",
  "pyo",
  "pyz",
  "pyzw",
  "mjs",
  "cjs",
  "msc",
  "application"
]);
function openWithSystem(file) {
  if (RUNNABLE.has(path.extname(file).slice(1).toLowerCase())) throw Error("可执行的文件不在此打开，请到资源管理器里自行处理");
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw Error("文件不存在");
  const real = fs.realpathSync(file);
  const runnable = RUNNABLE.has(path.extname(real).slice(1).toLowerCase());
  // POSIX 下扩展名不能代表是否可执行；原件有执行位时交给人自行处理。
  const executable = process.platform !== "win32" && Boolean(fs.statSync(real).mode & 0o111);
  if (runnable || executable) throw Error("可执行的文件不在此打开，请到资源管理器里自行处理");
  openPath(file);
}
// 读盘上的 JSON 文本：带 UTF-8 BOM 的（PowerShell 5.1 的 -Encoding UTF8、旧记事本都会写）先去掉，不然 JSON.parse 认不得
function parseJsonText(text) {
  return JSON.parse(String(text).replace(/^\uFEFF/, ""));
}
// 读桥接自己记的一份 JSON（登录、簿记、索引……）：没有、读不了、坏了都当没有，回 fallback
function readJsonFile(file, fallback = null) {
  try {
    return parseJsonText(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}
// 一件文件内容的 SHA-1：边读边算，不把整份读进内存
async function fileHash(file, signal = undefined) {
  const hash = crypto.createHash("sha1");
  for await (const chunk of fs.createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest("hex");
}
// 把一份文件流交给回应：客户端中途断开时主动关掉文件流，别让描述符挂到进程退出
function pipeToResponse(source, res) {
  const stop = () => source.destroy();
  res.once("close", stop);
  source.once("close", () => res.removeListener("close", stop));
  source.on("error", () => res.destroy()).pipe(res);
}
module.exports = {
  LARGE_REQUEST_LIMIT,
  sendJson,
  readJson,
  jsonRoute,
  requestSignal,
  onResponseSettled,
  stamp,
  hostMatchesPort,
  errorText,
  uniqueStamp,
  writeAtomic,
  replaceFile,
  receiveUpload,
  fileMime,
  sendFile,
  openWithSystem,
  parseJsonText,
  readJsonFile,
  fileHash,
  pipeToResponse
};
