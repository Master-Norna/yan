// 本机网页按浏览器原生方式打开：每次预览起一个只服务这一层目录的本机来源（127.0.0.1 上另取一个端口），
// 站点根就是那一层目录。网页拿到的地址、来源与存储分区，同「在本机起一个静态服务」时一样，
// 于是相对路径、站点根路径（/assets/…）、模块、Worker、localStorage、Cookie 都由浏览器自己处理，言不再逐样补兼容。
// 入口有两处（工作区的页面、卷宗与正文链接点开的整页预览），根都是「人指定的那一层」或文件所在目录。
// 三道边界不变：取件只在那一层目录之内（含链接与机密文件名）、网页与言不同源（端口不同，够不着桥接与言的存储）、
// 这一份地址只许言的页面嵌（frame-ancestors）。端口是随机取的，它本身就是凭据，故不写进日志。
"use strict";
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { fileMime, sendFile, jsonRoute, onResponseSettled } = require("../http.js");
const { screenPath, screenStorePath } = require("../sandbox.js");
const { resolveFile, pathIsInside, relPath } = require("./paths.js");

const ID = /^[a-f0-9]{32}$/,
  MAX_PREVIEWS = 64,
  IDLE_MS = 60 * 60 * 1000,
  // 单个文件的上限，与对话文件同一条线。预览页是稿子自己带来的脚本，不该借这一份地址把超大媒体、数据整份整份地拉；
  // 再大的件用本机程序打开。流式发送本身不占内存，限的是磁盘与连接上的反复读取。
  FILE_BYTES = 256 * 1024 * 1024,
  DRAFT_BYTES = 1024 * 1024,
  // 网址以「/」结尾（含只有根）时落到哪一件上：与常见的静态服务一致，网页里链到「./」也能落到项目首页
  INDEX = ["index.html", "index.htm"];
// fileMime 是给「看一份文件」用的（.js 会当纯文本），网页里这几样要按浏览器认的类型给；其余照它的表。
// wasm、字体、source map 这几样浏览器认 MIME（WASM 尤其：instantiateStreaming 只吃 application/wasm），
// fileMime 的表里没有，缺了会被当二进制送出去、网页那一步就断。cjs 同理，在 fileMime 里是纯文本。
const WEB_TYPES = new Map([
  [".html", "text/html"],
  [".htm", "text/html"],
  [".js", "text/javascript"],
  [".mjs", "text/javascript"],
  [".cjs", "text/javascript"],
  [".css", "text/css"],
  [".xml", "application/xml"],
  [".wasm", "application/wasm"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".ttf", "font/ttf"],
  [".otf", "font/otf"],
  [".map", "application/json; charset=utf-8"],
  [".webmanifest", "application/manifest+json"]
]);
const typeOf = name => WEB_TYPES.get(path.extname(name).toLowerCase()) || fileMime(name);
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
// 不暴露点目录、数据流、Windows 别名或设备。解码只做一次，解出的分隔符不能当作文件名。
const visiblePart = name =>
  name &&
  !name.startsWith(".") &&
  !/[/:\\\u0000-\u001f\u007f]/.test(name) &&
  (process.platform !== "win32" || (!/[<>"|?*]|[ .]$/.test(name) && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)));
// 网址里的路径按段解码；「/」结尾（含空路径）按目录处理。
// @param {string} pathname @returns {{parts:string[], dir:boolean}}
function urlParts(pathname) {
  const tail = pathname.replace(/^\/+/, "");
  return { parts: tail.split("/").filter(Boolean).map(decodeURIComponent), dir: !tail || tail.endsWith("/") };
}
// 每一份预览另取一个端口。端口不复用：来源（协议+主机+端口）因此每份预览都不同，
// 上一次预览留下的 Service Worker、IndexedDB、缓存不会落到下一次头上（见 usedPorts）。
// Cookie 仍按主机走（见 docs/stage.md 的边界）：换成别的回环地址来隔 Cookie，框就成了跨站，
// Edge 默认挡掉跨站 Cookie，预览页连自己的 Cookie 都用不了——这一条量过（同站的参照能用，跨站的不能）。
function listen(server) {
  return new Promise((resolve, reject) => {
    const fail = error => {
      try {
        server.close();
      } catch {}
      reject(error);
    };
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", fail);
      resolve();
    });
  });
}

module.exports = function createWorkPreview({ resolveWorkdir, storeRoot, bridgePort = 8787 }) {
  const sessions = new Map();
  // 这个桥接进程用过的端口：同一端口再开预览就换一个，免得浏览器把上一份的存储与 Service Worker 接着用。
  // 重启桥接后这份名单就没了，跨重启的端口复用不去追（浏览器那一侧无从清）。
  const usedPorts = new Set();
  // 只许言的页面嵌这一份：别的网站即使猜到端口也套不进自己的框。
  const policy = `frame-ancestors 'self' http://127.0.0.1:${bridgePort} http://localhost:${bridgePort}`;
  function forget(id) {
    const session = sessions.get(id);
    if (!session) return;
    clearTimeout(session.expiry);
    sessions.delete(id);
    // 关掉这个来源，连同挂在它上面的长连接（网页的视频、事件流）
    session.server.closeAllConnections?.();
    session.server.close();
  }
  async function fileIn(root, parts, isDraft) {
    if (!parts.length || !parts.every(visiblePart) || screenPath(parts.join("/"))) return null;
    const name = parts.at(-1);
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
    return { real, stat };
  }
  // 这一份地址只认它自己那个端口：别的写法（域名解析过来的、别处转发的）一律不理
  const hostOk = (session, req) => {
    const host = String(req.headers.host || "").toLowerCase();
    return host === `127.0.0.1:${session.port}` || host === `localhost:${session.port}`;
  };
  async function serve(session, req, res) {
    const notFound = () => {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      res.end("未找到预览文件");
    };
    try {
      // 这一份来源只给网页用：不跟来路、不缓存地址，也不许别的站点借资源跨源读（见 Cross-Origin-Resource-Policy）
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
      if (!hostOk(session, req)) {
        res.writeHead(421, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("只受理发往这一份预览地址的请求");
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
        return res.end("预览只提供读取");
      }
      const target = urlParts(new URL(req.url, "http://127.0.0.1").pathname);
      const draftAt = parts => typeof session.draft === "string" && parts.join("/") === session.entry;
      let parts = target.parts;
      if (target.dir) {
        // 目录按站点的习惯取 index；取不到就是 404，不列目录
        const found = [];
        for (const name of INDEX) {
          const candidate = [...parts, name];
          if (await fileIn(session.root, candidate, draftAt(candidate))) {
            found.push(...candidate);
            break;
          }
        }
        if (!found.length) return notFound();
        parts = found;
      }
      const isDraft = draftAt(parts),
        file = await fileIn(session.root, parts, isDraft).catch(() => null);
      if (!file || sessions.get(session.id) !== session) return notFound();
      session.expiry.refresh();
      sessions.delete(session.id);
      sessions.set(session.id, session);
      if (isDraft) {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": Buffer.byteLength(session.draft),
          "Cache-Control": "no-store",
          "Content-Security-Policy": policy
        });
        return res.end(req.method === "HEAD" ? undefined : session.draft);
      }
      // 校验的是普通文件，再核打开的句柄确为那一件；发送不再重新按路径打开。
      let handle;
      try {
        const { real, stat } = file;
        handle = await fs.open(real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
        const opened = await handle.stat();
        if (
          !opened.isFile() ||
          opened.dev !== stat.dev ||
          opened.ino !== stat.ino ||
          (await fs.realpath(real)) !== real ||
          sessions.get(session.id) !== session
        )
          return notFound();
        // 原件按字节流出，不先按文本抽取；只看文件头给无编码声明的 HTML 一个 UTF-8 默认值。
        const type = typeOf(parts.at(-1)),
          contentType = type === "text/html" ? await htmlMime(handle) : type;
        const stream = handle;
        handle = null; // sendFile 接手并关闭句柄
        await sendFile(req, res, real, {
          name: parts.at(-1),
          maxBytes: FILE_BYTES,
          handle: stream,
          // 网页就是网页：CSP 只留「谁可以嵌它」这一条，其余照浏览器默认。网页能取什么，与在本机起一个静态服务时一致
          headers: { "Content-Type": contentType, "Content-Security-Policy": policy }
        });
      } catch {
        if (!res.headersSent) notFound();
        else res.destroy();
      } finally {
        await handle?.close();
      }
    } catch {
      if (!res.headersSent) notFound();
      else res.destroy();
    }
  }
  const start = jsonRoute(
    async (body, _req, res) => {
      const root = resolveWorkdir(body.workdir),
        file = resolveFile(body.path);
      if (isShare(root) || !pathIsInside(root, file) || !isHtml(file)) throw Error("须是本机目录内的一件网页");
      // 根是人选的那一层（工作区、卷宗，或文件所在目录），允许它自身是链接；登记后以实际目录为根，不能随原来的链接改指向。
      const realRoot = await fs.realpath(root);
      if (isShare(realRoot) || realRoot === path.parse(realRoot).root) throw Error("不可预览此目录中的网页");
      const parts = relPath(root, file).split("/"),
        draft = body.draft;
      if (draft != null && (typeof draft !== "string" || Buffer.byteLength(draft) > DRAFT_BYTES)) throw Error("网页草稿内容过大或无效");
      if (!(await fileIn(realRoot, parts, typeof draft === "string"))) throw Error("网页不在可预览范围内");
      const id = randomBytes(16).toString("hex");
      if (sessions.size >= MAX_PREVIEWS) forget(sessions.keys().next().value);
      /** @type {{id:string, root:string, entry:string, draft:string|null, port:number, server:import("node:http").Server, expiry:NodeJS.Timeout}} */
      const session = /** @type {any} */ ({ id, root: realRoot, entry: parts.join("/"), draft, port: 0, server: null });
      // 端口由系统分配；分到这个桥接进程用过的就关掉、换一个再来（至多几回）。
      // 起不来（端口耗尽之类）就把这一笔当作没登记，页面照旧拿到一句说明。
      let failure = null;
      for (let attempt = 0; attempt < 8; attempt++) {
        session.server = http.createServer((req, res) => void serve(session, req, res));
        failure = await listen(session.server).then(
          () => null,
          error => error
        );
        if (failure) break;
        const port = /** @type {import("node:net").AddressInfo} */ (session.server.address()).port;
        if (!usedPorts.has(port)) {
          session.port = port;
          usedPorts.add(port);
          break;
        }
        await new Promise(resolve => session.server.close(resolve));
        session.server = null;
      }
      if (!session.server || !session.port) throw Error(`未能开始预览：${failure?.code || failure?.message || "端口复用"}`);
      session.expiry = setTimeout(() => forget(id), IDLE_MS).unref();
      sessions.set(id, session);
      onResponseSettled(res, finished => {
        if (!finished) forget(id);
      });
      return { id, url: `http://127.0.0.1:${session.port}/${parts.map(encodeURIComponent).join("/")}` };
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
  return { routes: { "POST /api/work/html-preview": start, "POST /api/work/html-preview/close": close } };
};
