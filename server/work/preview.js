// 本机网页走浏览器原生加载：受信页面登记一份预览，沙箱只拿到那一份目录的临时只读地址。
// 入口有两处（工作区的页面、卷宗与正文链接点开的整页预览），根都是「人指定的那一层」或文件所在目录。
"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { fileMime, sendFile, jsonRoute, onResponseSettled } = require("../http.js");
const { screenPath, screenStorePath } = require("../sandbox.js");
const { resolveFile, pathIsInside, relPath } = require("./paths.js");

const PREFIX = "/work-preview/",
  ID = /^[a-f0-9]{32}$/,
  MAX_PREVIEWS = 64,
  IDLE_MS = 60 * 60 * 1000,
  // 单个文件的上限，与对话文件同一条线。预览页是稿子自己带来的脚本，不该借这一份地址把超大媒体、数据整份整份地拉；
  // 再大的件用本机程序打开。流式发送本身不占内存，限的是磁盘与连接上的反复读取。
  FILE_BYTES = 256 * 1024 * 1024,
  DRAFT_BYTES = 1024 * 1024;
const TYPES = new Map([
  [".html", "text/html"],
  [".htm", "text/html"],
  [".js", "text/javascript"],
  [".mjs", "text/javascript"],
  [".css", "text/css"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"],
  [".wasm", "application/wasm"]
]);
function previewMime(file) {
  const known = fileMime(file);
  return (
    TYPES.get(path.extname(file).toLowerCase()) ||
    (/^(?:image|audio|video)\//.test(known) || /^(?:application\/json|text\/csv);/.test(known) ? known : null)
  );
}
// 浏览器仍识别原件的 BOM 与页内 charset；没有声明的网页通常是 UTF-8，而不是浏览器的旧默认编码。
async function htmlMime(handle) {
  const bytes = Buffer.alloc(1024);
  const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
  const head = bytes
    .subarray(0, bytesRead)
    .toString("latin1")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  return /<meta[\t\n\f\r ][^>]*\bcharset\s*=/i.test(head) ? "text/html" : "text/html; charset=utf-8";
}
const isHtml = file => /\.html?$/i.test(file);
const isShare = file => /^[\\/]{2}/.test(file);
// 临时地址本身就是凭据（见 serve 里跨源那一节）：调试日志里只留前缀和「<id>」，别让日志成为泄露口。
// 编号后面可能紧跟子路径或查询串，也可能就到头。
const redactPath = urlPath => String(urlPath || "").replace(/^\/work-preview\/[a-f0-9]{32}(?=\/|\?|$)/, `${PREFIX}<id>`);
// 不暴露点目录、数据流、Windows 别名或设备。解码只做一次，解出的分隔符不能当作文件名。
const visiblePart = name =>
  name &&
  !name.startsWith(".") &&
  !/[/:\\\u0000-\u001f\u007f]/.test(name) &&
  (process.platform !== "win32" || (!/[<>"|?*]|[ .]$/.test(name) && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)));

module.exports = function createWorkPreview({ resolveWorkdir, storeRoot }) {
  const sessions = new Map();
  function forget(id) {
    clearTimeout(sessions.get(id)?.expiry);
    sessions.delete(id);
  }
  async function fileIn(root, parts, isDraft) {
    if (!parts.length || !parts.every(visiblePart) || screenPath(parts.join("/"))) return null;
    const name = parts.at(-1),
      type = previewMime(name);
    if (!type) return null;
    // 不跟子路径里的链接 / junction，尤其不能为了判断「是否在根内」而先碰链接指向的共享盘。
    let target = root,
      stat;
    for (const [index, part] of parts.entries()) {
      target = path.join(target, part);
      const leaf = index === parts.length - 1;
      stat = await fs.lstat(target).catch(error => {
        if (leaf && isDraft && error.code === "ENOENT") return null;
        throw error;
      });
      if (leaf ? stat && !stat.isFile() : !stat.isDirectory()) return null;
    }
    const real = stat ? await fs.realpath(target) : path.join(await fs.realpath(path.dirname(target)), name),
      relative = relPath(root, real),
      storage = storeRoot(),
      realStorage = storage && (await fs.realpath(storage).catch(() => storage));
    if (
      !pathIsInside(root, real) ||
      !relative.split("/").every(visiblePart) ||
      screenPath(relative) ||
      screenStorePath(target, storage) ||
      screenStorePath(real, realStorage)
    )
      return null;
    return { real, stat, type };
  }
  const start = jsonRoute(
    async (body, _req, res) => {
      const root = resolveWorkdir(body.workdir),
        file = resolveFile(body.path);
      if (isShare(root) || !pathIsInside(root, file) || !isHtml(file)) throw Error("须是本机目录内的一件网页");
      // 根是人选的那一层（工作区、卷宗，或文件所在目录），允许它自身是链接；登记后以实际目录为根，不能随原来的链接改指向。
      const realRoot = await fs.realpath(root);
      if (isShare(realRoot) || realRoot === path.parse(realRoot).root) throw Error("不可预览此目录中的网页");
      const parts = relPath(root, file).split("/");
      const draft = body.draft;
      if (draft != null && (typeof draft !== "string" || Buffer.byteLength(draft) > DRAFT_BYTES)) throw Error("网页草稿内容过大或无效");
      if (!(await fileIn(realRoot, parts, typeof draft === "string"))) throw Error("网页不在可预览范围内");
      const id = randomBytes(16).toString("hex"),
        entry = parts.map(encodeURIComponent).join("/");
      if (sessions.size >= MAX_PREVIEWS) forget(sessions.keys().next().value);
      const expiry = setTimeout(() => forget(id), IDLE_MS).unref();
      sessions.set(id, { root: realRoot, entry: parts.join("/"), draft, expiry });
      onResponseSettled(res, finished => {
        if (!finished) forget(id);
      });
      return { id, url: `${PREFIX}${id}/${entry}` };
    },
    undefined,
    2 * DRAFT_BYTES
  );

  const close = jsonRoute(
    body => {
      if (ID.test(String(body.id || ""))) forget(body.id);
      return { ok: true };
    },
    undefined,
    1024
  );

  async function serve(req, res, urlPath) {
    const notFound = () => {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("未找到预览文件");
    };
    if (req.method !== "GET" && req.method !== "HEAD") return notFound();
    // URL 不作为普通页面直接打开；框内跳转与子资源仍按同一份只读目录取。
    if (req.headers["sec-fetch-mode"] === "navigate" && req.headers["sec-fetch-dest"] !== "iframe") return notFound();
    const [id, ...encoded] = urlPath.slice(PREFIX.length).split("/"),
      session = ID.test(id) && sessions.get(id);
    if (!session) return notFound();
    const asset = `http://${req.headers.host}${PREFIX}${id}/`;
    // 和 iframe 属性各设一道沙箱。能力 URL 不是浏览器同源授权；模块脚本与静态 fetch 仅在这个前缀内可跨源读取。
    // 不设 frame-ancestors：网页自己嵌的框是沙箱里的沙箱，嵌入者的来源已是不透明（"null"），'self' 与 '*' 都对不上，
    // 连网页自己的子页都会被挡成「已阻止此内容」（不设即不限）。边界仍在地址里的 128 位随机数——拿到地址的一方
    // 本就能整份读，见下面跨源那一节。
    const policy = [
      "sandbox allow-scripts",
      "default-src 'none'",
      `script-src ${asset} 'unsafe-inline' data: blob:`,
      `style-src ${asset} 'unsafe-inline'`,
      `img-src ${asset} data: blob:`,
      `media-src ${asset} data: blob:`,
      `font-src ${asset} data:`,
      `connect-src ${asset}`,
      "worker-src 'none'",
      // 网页自己嵌的框（同目录的子页、about:blank）：与图、样式、脚本同一条线，只认这一层。
      // 早先只给 about:，本地作业页里 <iframe src="a.html" name="…"> 那种「点链接换框」的用法一律被拦，
      // 浏览器里看得到、预览里却显示「已阻止此内容」，像是预览抽坏了。
      `frame-src ${asset} about:`,
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'"
    ].join("; ");
    res.setHeader("Content-Security-Policy", policy);
    res.setHeader("X-DNS-Prefetch-Control", "off");
    // 这一页自己是不透明来源，任何网站放出的沙箱 iframe 也是：CORS 请求都报 Origin: null，按来源分不出谁是谁。
    // 真正的边界是地址里的 128 位随机数——拿到地址的一方本就能整份读，把许可收成 null 也挡不住（浏览器实测过）。
    // 所以照给 *（模块脚本、fetch、字体都要它），另把地址从日志里抹掉（见 redactPath）。
    res.setHeader("Access-Control-Allow-Origin", "*");
    const parts = encoded.map(part => {
      try {
        return decodeURIComponent(part);
      } catch {
        return "";
      }
    });
    const isDraft = typeof session.draft === "string" && parts.join("/") === session.entry,
      file = await fileIn(session.root, parts, isDraft).catch(() => null);
    if (!file || sessions.get(id) !== session) return notFound();
    session.expiry.refresh();
    sessions.delete(id);
    sessions.set(id, session);
    if (isDraft) {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(session.draft)
      });
      return res.end(req.method === "HEAD" ? undefined : session.draft);
    }
    // 校验的是普通文件，再核打开的句柄确为那一件；发送不再重新按路径打开。
    let handle;
    try {
      const { real, stat, type } = file;
      handle = await fs.open(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
      const opened = await handle.stat();
      if (
        !opened.isFile() ||
        opened.dev !== stat.dev ||
        opened.ino !== stat.ino ||
        (await fs.realpath(real)) !== real ||
        sessions.get(id) !== session
      )
        return notFound();
      // 原件按字节流出，不先按文本抽取；只看文件头给无编码声明的 HTML 一个 UTF-8 默认值。
      const contentType = type === "text/html" ? await htmlMime(handle) : type;
      const stream = handle;
      handle = null; // sendFile 接手并关闭句柄
      await sendFile(req, res, real, {
        name: parts.at(-1),
        maxBytes: FILE_BYTES,
        handle: stream,
        headers: { "Content-Type": contentType, "Cache-Control": "no-store", "Content-Security-Policy": policy }
      });
    } catch {
      if (!res.headersSent) notFound();
      else res.destroy();
    } finally {
      await handle?.close();
    }
  }
  return {
    prefix: PREFIX,
    serve,
    redactPath,
    routes: { "POST /api/work/html-preview": start, "POST /api/work/html-preview/close": close }
  };
};
