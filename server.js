"use strict";
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
// 拼接规则（server/build.js）的修改时间变了就重新载入：页面脚本本是即时拼的，改拼法也不必重启桥接
const BUILD_FILE = require.resolve("./server/build.js");
let bundler = require(BUILD_FILE),
  bundlerStamp = fs.statSync(BUILD_FILE).mtimeMs;
function currentBundler() {
  const stamp = fs.statSync(BUILD_FILE).mtimeMs;
  if (stamp !== bundlerStamp) {
    delete require.cache[BUILD_FILE];
    bundler = require(BUILD_FILE);
    bundlerStamp = stamp;
  }
  return bundler;
}
const { sendJson, stamp, hostMatchesPort, pipeToResponse } = require("./server/http.js");
const createIdleTracker = require("./server/lifecycle.js");
const { openUrl, systemProxy } = require("./server/platform.js");
const { hideFromTaskbar } = require("./server/taskbar.js");
// 出网跟代理走：环境变量里设了就用它，没设再看系统代理；只交给 Node 的 fetch 与 http 全局代理，不写进 process.env——
// 模型跑的 pip、npm 照旧各凭各的。联网翻页（web.js）自带地址门禁、另起连接，不经这里。Node 24 起才有这个口子，旧版照旧直连
const PROXY = (() => {
  const env = process.env,
    https = env.HTTPS_PROXY || env.https_proxy,
    plain = env.HTTP_PROXY || env.http_proxy;
  const proxy =
    https || plain
      ? { HTTPS_PROXY: https || plain, HTTP_PROXY: plain || https, NO_PROXY: env.NO_PROXY || env.no_proxy || "" }
      : systemProxy();
  const setProxy = /** @type {any} */ (http).setGlobalProxyFromEnv;
  if (!proxy || typeof setProxy !== "function") return "";
  // 本机的几处（假服务、本地模型、游目调试口）无论如何直连
  proxy.NO_PROXY = [proxy.NO_PROXY, "localhost", "127.0.0.1", "::1"].filter(Boolean).join(",");
  setProxy(proxy);
  return proxy.HTTPS_PROXY;
})();
// 联网：地址门禁、翻网页、检索、调接口
const WEB = require("./server/web.js");
const SEARCH = require("./server/search.js");

const ROOT = __dirname;
const HOST = "127.0.0.1";
const PORT = Number(process.env.YAN_PORT || 8787);
const OPEN_PAGE = process.argv.includes("--open") && !process.argv.includes("--no-open");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".pfb": "application/octet-stream",
  ".bcmap": "application/octet-stream"
};

// 这次请求的路径（解码后）。写坏的百分号转义不在这里报错：安全头照旧按主页面给，后面的 404/400 会接住
function requestPath(req) {
  try {
    return decodeURIComponent(new URL(req.url, `http://${HOST}`).pathname);
  } catch {
    return null;
  }
}

function securityHeaders(req, res) {
  // 安全头按解码后的路径判定，且不分大小写，兼顾大小写不敏感文件系统上的预览页写法
  const isPreview = (requestPath(req) || "").toLowerCase() === "/preview.html";
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  // 主页面另许连本机的 ws：看台直连模型所用浏览器的调试口（见 server/stage.js）。
  // preview.html 只允许被本站（主页面）嵌入，且只有它需要执行 blob: 脚本；否则任意网站都能把它 iframe 进去并注入脚本读取 localStorage
  // frame-src 另放本机任意端口：工作区、卷宗与正文链接里的本机网页由各自那一份预览来源（见 server/work/preview.js）出，端口当场取的
  res.setHeader(
    "Content-Security-Policy",
    isPreview
      ? "default-src 'self'; script-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'"
      : `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws://127.0.0.1:*; frame-src 'self' http://127.0.0.1:*; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`
  );
}
// 能调桥接的页面：本机来源。别的网站连模型转发、列模型也不许借道——那等于让任意网页经桥接往局域网里发请求。
// 来源为 "null" 的一概不认：file:// 打开的页面是它，可任何网站嵌一个开了沙箱的 iframe 也是它，分不出来；
// file:// 打开的页面因此接不上桥接，页面只提示去 http://127.0.0.1:端口 打开
function allowedOrigin(origin) {
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin || "");
}
// Host 头只认本机的这个端口：防 DNS 重绑定（判据在 server/http.js 的 hostMatchesPort，端口是 80 时也认不带端口的主机名）
function trustedHost(req) {
  return hostMatchesPort(req.headers.host, PORT);
}
function corsHeaders(req, res) {
  const origin = req.headers.origin;
  if (!allowedOrigin(origin)) return;
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.headers["access-control-request-private-network"] === "true") res.setHeader("Access-Control-Allow-Private-Network", "true");
}
// 执事接口能执行本机指令，不能只依赖 CORS：不可信页面即使读不到响应，也可能用简单请求触发副作用。
// 无 Origin 的本机脚本仍可调用；浏览器只接受本站页面，「本站」按桥接此刻的端口（YAN_PORT）认，换了端口自然跟着换。
function trustedWorkRequest(req) {
  const origin = req.headers.origin;
  // img / video 等浏览器 GET 通常不带 Origin，仍须按 Fetch Metadata 拒绝跨站与别的本机来源。
  if (!origin) return !req.headers["sec-fetch-site"] || ["same-origin", "none"].includes(req.headers["sec-fetch-site"]);
  try {
    const url = new URL(origin),
      port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    return url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname.toLowerCase()) && port === PORT;
  } catch {
    return false;
  }
}
let APP_VERSION = "";
try {
  APP_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")).version || "";
} catch {}
// 桥接自己的代码（server.js、server/）在启动之后又改过：页面据此提醒重启，
// 否则新页面对着旧桥接，接口对不上时的毛病无从查起。
// 拼接规则（server/build.js）不在其列：currentBundler 按 mtime 自己重载它，改它不必重启（见文件开头）
const STARTED_AT = Date.now();
// 更新执行器留在程序目录里的一次性口令：只有它拉起的那一只桥接拿得到（开机读走即删），
// 执行器据此把自己人与占着同一端口的另一份言分开，不必拿版本与启动时刻去猜
const LAUNCH_TOKEN = require("./server/update.js").takeLaunchToken(ROOT);
function bridgeStale() {
  const under = dir =>
    fs
      .readdirSync(dir, { withFileTypes: true })
      .flatMap(entry => (entry.isDirectory() ? under(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
  return [__filename, ...under(path.join(ROOT, "server"))]
    .filter(file => file !== BUILD_FILE)
    .some(file => fs.statSync(file).mtimeMs > STARTED_AT);
}
function handleBootstrap(req, res) {
  sendJson(res, 200, {
    version: APP_VERSION,
    // 更新执行器据此认得「这一轮真正启动的桥接」：启动器（open / 言.exe）未必就是它
    pid: process.pid,
    startedAt: STARTED_AT,
    // 本轮由更新执行器拉起时才有的口令；别的一份言报不出这一份
    launchToken: LAUNCH_TOKEN,
    stale: bridgeStale(),
    bundle: createHash("sha1").update(currentBundler().scriptStamp()).digest("base64url").slice(0, 12),
    // store：存储根的位置，fresh 是这个根还没立起来（页面据此把旧数据迁进来）
    store: STORE.describe(),
    work: {
      home: WORK.workHome(),
      archive: STORE.paths().archive,
      chats: STORE.paths().chats,
      files: STORE.paths().files,
      scratch: WORK.SCRATCH_DIR,
      platform: process.platform,
      shell: WORK.WORK_SHELL
    }
  });
}
// 存储根（默认 ~/.yan）：对话正作答、后台指令在跑、环境正准备或清空时不换
// （这些模块要用 STORE 的路径才能建，等换位置那一下再问它们）
const STORE = require("./server/store.js")({
  acquire: require("./server/root-lock.js"),
  working: () => CHATS.working(),
  background: () => WORK.backgroundRunning(),
  environment: () => ENV.busy(),
  beforeMove: () => {
    if (SKILLS.busy()) throw Error("有技能作业还在跑，等它结束再换");
    if (CHECKPOINTS.busy()) throw Error("有检查点作业还在跑，等它结束再换");
    USAGE.flush();
    // 游目这类 MCP 服务的 cwd、浏览器配置目录、下载目录都在准备那一刻按旧根拼死，连接复用也不看根。
    // 拷贝前先收掉：进程放开 profile，下一次取工具清单按新根重新 prepare；否则浏览器照旧写旧根，
    // 用户照提示删掉旧处后，登录态与下载随之丢掉
    MCP.closeAll();
  },
  onMove: () => {
    MODEL.resetAccountScope();
    ENV.resetJob();
    TIMERS.sync();
  }
});
// Windows 接存储根里的 环境/；macOS 接探到的系统工具目录。两路都给指令与本机 MCP 进程用
const ENV = require("./server/env/index.js")({
  envHome: () => STORE.paths().env,
  route: STORE.scopedRoute,
  // 后台指令同样咬住环境里的程序；本机 MCP（含游目）不在这里拦——它是常用路径，且换环境时由桥接自己断开重连。
  inUse: () => WORK.shellRunning() || WORK.backgroundRunning() || VIDEO.busy()
});
// 视频换壳：浏览器认不得的封装（如扩展名写作 mp4 的 MPEG-TS），预览时借环境入口或 macOS 探到的 ffmpeg 换进 MP4（见 server/video.js）
const VIDEO = require("./server/video.js")({
  cacheHome: () => path.join(STORE.paths().env, "cache", "视频"),
  ffmpeg: () => ENV.toolPath("ffmpeg")
});
const WORK = require("./server/work/index.js")({
  archiveHome: () => STORE.paths().archive,
  workHome: () => STORE.paths().work,
  storeRoot: () => STORE.paths().root,
  toolEnv: ENV.apply,
  playable: VIDEO.playable,
  bridgePort: PORT,
  scratchBusy: () => CHATS.working() > 0 || WORK.backgroundRunning()
});
// 技能：照 Claude Code 的 SKILL.md 写法，只认存储根/技能一处（见 server/skills.js）；随言带来的几份在 skills/，头一回列技能时拷进去
// （YAN_BUILTIN_SKILLS 给空串即不带，测试桥接用）
const SKILLS = require("./server/skills.js")({
  skillsHome: () => STORE.paths().skills,
  bundled: process.env.YAN_BUILTIN_SKILLS ?? path.join(ROOT, "skills"),
  route: STORE.scopedRoute
});
const CHATS = require("./server/chats.js")({
  chatsHome: () => STORE.paths().chats,
  // 对话接口的 root 原指对话目录；页面另报存储根，旧脚本仍可显式指定目录。
  route: (handle, describe, limit) => STORE.scopedRoute(handle, describe, { rootKey: "storeRoot", limit }),
  // 对话删了，它各答的检查点跟着删（见下）
  onDelete: id => CHECKPOINTS.dropConversation(id)
});
// 检查点：一答头一回动手改文件前记下目录的样子，可退回到那一刻（见 server/checkpoints.js）。存储根在工作目录里头时不把它记进去
const CHECKPOINTS = require("./server/checkpoints.js")({
  home: () => path.join(STORE.paths().root, "检查点"),
  deleted: id => CHATS.deleted(id),
  skip: () => [STORE.paths().root],
  route: (handle, describe) => STORE.scopedRoute(handle, describe, { rootKey: "storeRoot" })
});
// 候 · 等时刻：模型约好的时刻由桥接记着，到点落进 存储根/候/ 再交给页面（见 server/timers.js）
const TIMERS = require("./server/timers.js")({
  home: () => path.join(STORE.paths().root, "候"),
  known: CHATS.exists,
  route: STORE.scopedRoute,
  start: false
});
const FILES = require("./server/files.js")({
  filesHome: () => STORE.paths().files,
  playable: VIDEO.playable,
  route: STORE.scopedRoute,
  referenced: () => new Set([...CHATS.attachmentRefs(), ...STORE.draftAttachmentRefs()])
});
const STAGE_LIB = require("./server/stage.js");
// 检索与翻网页用的无头浏览器（直接请求被拦、网页要跑脚本时才起，见 server/headless.js）：配置目录只是 Cookie 与缓存，不算用户的东西，
// 放系统临时目录、不进存储根（也不进 环境/：清空环境时它若开着，删到一半就卡住）；按端口各一份，测试的桥接不与常开的那个共用
require("./server/headless.js").configure({ home: () => path.join(os.tmpdir(), `yan-检索浏览器-${PORT}`) });
// MCP：按设置里的配置起、连外部的 MCP 服务，把它们的工具交给页面
const MCP = require("./server/mcp/index.js")({
  version: APP_VERSION,
  toolEnv: ENV.apply,
  // 已落盘的设置是共享服务池的正本。旧页提交的工具清单不得替换它。
  configured: () => {
    const file = STORE.paths().config;
    if (!fs.existsSync(file)) return {};
    const settings = require("./server/http.js").parseJsonText(fs.readFileSync(file, "utf8")).settings || {};
    const servers = Object.fromEntries(Object.entries(settings.mcpServers || {}).filter(([, config]) => config && !config.disabled));
    if (settings.stage?.enabled) servers["游目"] = { stage: { browser: settings.stage.browser || "msedge" } };
    return servers;
  },
  // 游目自己的浏览器拼成整条；起 Playwright 的 MCP 时补齐游目要的接法（调试口、放行来源、窗口挪到屏幕外，并不占任务栏），见 server/stage.js
  prepare: config => STAGE_LIB.prepareMcp(config, { root: STORE.paths().root, bridgePort: PORT, offscreen: hideFromTaskbar })
});
// 看台：替页面问出模型所用浏览器的调试地址，其余页面直连（见 server/stage.js）
const STAGE = STAGE_LIB({ root: () => STORE.paths().root });
// 总线：长请求的响应从页面的一条事件流回去，不再一个请求占一条浏览器连接（见 server/bus.js）
const BUS = require("./server/bus.js")({ dispatch });
// 模型转发：测试连接、列模型、对话；各家接口的差异都在 server/model/ 的登记表里（ChatGPT 订阅的登录凭证随存储根）
const MODEL = require("./server/model/index.js")({ home: () => STORE.paths().root, route: STORE.scopedRoute });
// 用量簿：按日记各类花了多少，给设置里的用量卡看（见 server/usage.js）
const USAGE = require("./server/usage.js")({ file: () => path.join(STORE.paths().root, "用量.json"), route: STORE.scopedRoute });
// 更新：只查正式 Release、下载便携包；安装交给一份临时 Node 起的执行器（见 server/update.js 与 server/update-runner.js）
const UPDATE = require("./server/update.js").routes({
  version: APP_VERSION,
  port: PORT,
  storeRoot: () => STORE.paths().root,
  busy: () => {
    if (CHATS.working()) return "有对话正在作答，等答完再更新";
    if (WORK.backgroundRunning()) return "有后台指令在跑，等它结束再更新";
    if (ENV.busy()) return "环境正在准备或清空，等它结束再更新";
    if (SKILLS.busy()) return "有技能作业还在跑，等它结束再更新";
    if (CHECKPOINTS.busy()) return "有检查点作业还在跑，等它结束再更新";
    return "";
  }
});

// 接口表：「方法 路径」→ 处理函数。OPEN_ROUTES 是不必按方法、参数细判的那一半（引导、总线、只取公网内容的检索、更新检查），
// TRUSTED_ROUTES 那一半能碰本机磁盘与本机服务（执事、卷宗、对话目录、存储、附件、模型转发，以及能打本机与内网的翻网页、http_request）。
// 两半的来源门禁一样，见 dispatch：只认本站页面（桥接此刻的端口）与本机脚本，别的本机端口开的页面一律不认。
// 总线转交的请求仍由分发器照原门禁处理
const OPEN_ROUTES = {
    "GET /api/bootstrap": handleBootstrap,
    ...SEARCH.openRoutes,
    ...BUS.routes,
    ...UPDATE.openRoutes
  },
  TRUSTED_ROUTES = {
    ...WEB.routes,
    ...WORK.routes,
    ...SKILLS.routes,
    ...CHATS.routes,
    ...TIMERS.routes,
    ...CHECKPOINTS.routes,
    ...STORE.routes,
    ...FILES.routes,
    ...MCP.routes,
    ...ENV.routes,
    ...STAGE.routes,
    ...MODEL.routes,
    ...USAGE.routes,
    ...UPDATE.routes
  };
const ROUTES = new Map(Object.entries({ ...OPEN_ROUTES, ...TRUSTED_ROUTES }));

const NOT_FOUND_PAGE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>此页不存在 · 言</title><style>html,body{height:100%;margin:0}body{display:grid;place-items:center;background:#fbfaf6;color:#292724;font-family:"Noto Serif SC","Songti SC","STSong",serif}@media(prefers-color-scheme:dark){body{background:#1e1c19;color:#e6e1d6}}main{text-align:center;letter-spacing:.06em}.seal{display:inline-grid;place-items:center;width:34px;height:34px;border:1px solid #9b5540;color:#9b5540;font-size:18px;transform:rotate(-3deg)}h1{margin:18px 0 8px;font-weight:500;font-size:24px}p{margin:0 0 22px;opacity:.6;font-size:13px}a{color:#9b5540;text-decoration:none;font-size:13px;border-bottom:1px solid currentColor}</style></head><body><main><span class="seal">空</span><h1>此页不存在</h1><p>所寻之处并无一字</p><a href="/">回到案前</a></main></body></html>`;
// 页面脚本与样式由多段源文件拼成：按请求即时拼接（ETag 取各段的大小与修改时间），src/ 改一段、刷新即生效；不落成文件
const BUNDLES = {
  "/support.js": { build: () => currentBundler().bundleScript(), type: "application/javascript; charset=utf-8" },
  "/app.css": { build: () => currentBundler().bundleStyles(), type: "text/css; charset=utf-8" }
};
// ETag 与响应体跟着拼接结果的版本戳走：304 命中时连哈希与 Buffer 都不必重算（拼接本身已按戳缓存，见 server/build.js）
const BUNDLE_CACHE = new Map();
// web/ 整片按站点根开放：子目录里的字体、图片与根上那几件一样是公开资源，加一件只需放进去；
// vendor/ 是随页面分发的纯前端资源，i18n/ 是界面的译文表，都在仓库根下的原位置；提示词随页面脚本拼进 /support.js。
const PAGE_DIR = path.join(ROOT, "web");
const REAL_ROOT = fs.realpathSync(ROOT),
  REAL_PAGE_DIR = fs.realpathSync(PAGE_DIR);
function publicStaticTarget(requested) {
  // URL 路径里的反斜杠在 Windows 上也是目录分隔符；先统一再规范化，vendor/../server.js 不能借前缀混进来。
  const webPath = requested.replace(/\\/g, "/"),
    normalized = path.posix.normalize(webPath);
  if (normalized !== webPath || normalized.startsWith("../") || path.posix.isAbsolute(normalized)) return null;
  const shared = normalized.startsWith("vendor/") || normalized.startsWith("i18n/");
  // web/ 的真实路径须仍在 web/ 内；vendor/ 与 i18n/ 则按仓库根解析并检查。
  const base = shared ? REAL_ROOT : REAL_PAGE_DIR;
  const candidate = path.resolve(base, ...normalized.split("/"));
  if (!fs.existsSync(candidate)) return null;
  const file = fs.realpathSync(candidate),
    relative = path.relative(base, file);
  if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  const stat = fs.statSync(file);
  return stat.isFile() ? { file, stat } : null;
}
function serveBundle(req, res, urlPath) {
  const entry = BUNDLES[urlPath];
  if (!entry) return false;
  const bundle = entry.build();
  if (!bundle.files.length) return false;
  let cached = BUNDLE_CACHE.get(urlPath);
  if (cached?.stamp !== bundle.stamp) {
    // 版本戳是各段的名字、大小、修改时间连成的一长串：整串取指纹，不能只截开头——后面哪段改了，开头照旧
    cached = {
      stamp: bundle.stamp,
      etag: `W/"${createHash("sha1").update(bundle.stamp).digest("base64url")}-${bundle.text.length.toString(16)}"`,
      body: Buffer.from(bundle.text, "utf8")
    };
    BUNDLE_CACHE.set(urlPath, cached);
  }
  const headers = { "Content-Type": entry.type, "Cache-Control": "no-cache", ETag: cached.etag };
  if (req.headers["if-none-match"] === cached.etag) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  res.writeHead(200, { ...headers, "Content-Length": cached.body.length });
  res.end(req.method === "HEAD" ? undefined : cached.body);
  return true;
}
function sendNotFound(res) {
  res.writeHead(404, { "Content-Type": MIME[".html"], "Cache-Control": "no-store" });
  res.end(NOT_FOUND_PAGE);
}
function serveStatic(req, res) {
  const urlPath = requestPath(req);
  if (urlPath === null) {
    // 写坏的百分号转义是请求本身的问题，不是桥接出错：静态路径当作没有这件，接口当作参数不对
    if (req.url.startsWith("/api/")) return sendJson(res, 400, { error: "路径编码有误" });
    return sendNotFound(res);
  }
  if (serveBundle(req, res, urlPath)) return;
  const requested = urlPath === "/" ? "index.html" : urlPath.slice(1);
  const target = publicStaticTarget(requested);
  if (!target) {
    if (urlPath.startsWith("/api/")) return sendJson(res, 404, { error: "未找到接口" });
    return sendNotFound(res);
  }
  const { file, stat } = target;
  // no-cache 要求重新验证；带上 ETag 与 Last-Modified，这里按 If-None-Match 命中才回 304
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const headers = {
    "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
    "Cache-Control": "no-cache",
    ETag: etag,
    "Last-Modified": stat.mtime.toUTCString()
  };
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(200, { ...headers, "Content-Length": stat.size });
  if (req.method === "HEAD") return res.end();
  // 客户端读到一半就走了（下大件时按「停止」、切页）：主动关掉文件流，别让描述符挂到进程退出
  pipeToResponse(fs.createReadStream(file), res);
}

// YAN_DEBUG=1：把每个请求与异常断开都打到控制台，排查「页面说桥接没起」这类问题时用
const DEBUG = /^(1|true|yes)$/i.test(String(process.env.YAN_DEBUG || ""));
// 一次请求的分发：直接发来的与总线转进来的（server/bus.js）走同一套门禁与接口表
async function dispatch(req, res) {
  if (DEBUG) {
    console.log(`${stamp()} ${req.method} ${req.url} origin=${req.headers.origin || "-"}`);
    res.on("close", () => {
      if (!res.writableFinished) console.log(`${stamp()}   ↳ ${req.method} ${req.url} 连接在响应写完前断开`);
    });
  }
  try {
    securityHeaders(req, res);
    if (!trustedHost(req)) {
      res.writeHead(421, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("只受理发往本机桥接地址的请求");
    }
    const urlPath = new URL(req.url, `http://${HOST}`).pathname;
    if (urlPath.startsWith("/api/") && req.headers[WEB.OUTBOUND_MARK] !== undefined)
      return sendJson(res, 403, { error: "桥接不受理自己转出的请求" });
    // 来源门禁对 /api/ 一视同仁：别的本机端口开的页面同样不认。引导会给出存储根与工作目录，
    // 检索要占用公网出口与无头浏览器，总线会让页面丢开普通连接——这些都不该由一个不相干的页面来花。
    if (urlPath.startsWith("/api/") && !trustedWorkRequest(req))
      return sendJson(res, 403, { error: "此页面无权调用本机桥接，请从桥接地址打开「言」" });
    // 工作区网页的静态地址不归桥接：每一份预览由自己那个本机来源（随机端口）出（见 server/work/preview.js）
    corsHeaders(req, res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      return res.end();
    }
    const handler = ROUTES.get(`${req.method === "HEAD" ? "GET" : req.method} ${urlPath}`);
    if (handler) return await handler(req, res);
    if (req.method === "GET" || req.method === "HEAD") return serveStatic(req, res);
    sendJson(res, 405, { error: "不支持此请求" });
  } catch (error) {
    if (!res.headersSent) sendJson(res, 500, { error: String(error.message || error).slice(0, 500) });
    else res.end();
  }
}
// 总线只是传输方式：退回普通 HTTP 的页面也要保活，在途请求（包括 SSE）未结束不能退出。
const idle = createIdleTracker();
const exitWithPage = process.argv.includes("--exit-with-page");
const server = http.createServer((req, res) => {
  if (exitWithPage && trustedHost(req)) idle.track(res);
  void dispatch(req, res);
});
server.on("error", async (/** @type {NodeJS.ErrnoException} */ error) => {
  if (error.code === "EADDRINUSE") {
    const address = `http://${HOST}:${PORT}`;
    // 只有同版才可接用。异版仍留在原端口，不替用户结束它的任务，也不开旧页面。
    const running = /** @type {any} */ (
      await fetch(`${address}/api/bootstrap`, { redirect: "error", signal: AbortSignal.timeout(2000) })
        .then(r => (r.ok ? r.json() : null))
        .catch(() => null)
    );
    if (running?.work) {
      const version = typeof running.version === "string" ? running.version : "";
      if (version && version === APP_VERSION && STORE.sameRoot(running.store?.root)) {
        console.log(`言已在运行：${address}`);
        if (OPEN_PAGE) openUrl(address);
        process.exit(0);
      }
      if (version && version === APP_VERSION) {
        console.error(
          "端口上已有同版言，但存储位置不同或未知。请先退出旧桥接，或选择另一端口。\nSame version, but a different or unknown storage location. Quit the old bridge or choose another port."
        );
        process.exit(1);
      }
      console.error(
        `端口 ${PORT} 上已有言的桥接（${version || "版本未知"}），与本次启动的版本（${APP_VERSION || "未知"}）不符。请先退出正在运行的桥接，再重试。\n` +
          `The Yan bridge on port ${PORT} (${version || "unknown version"}) does not match this launch (${APP_VERSION || "unknown version"}). Quit the running bridge before retrying.`
      );
    } else console.error(`端口 ${PORT} 已被占用，可设置 YAN_PORT 后重试。`);
  } else console.error(error);
  process.exit(1);
});
server.on("clientError", (/** @type {NodeJS.ErrnoException} */ error, socket) => {
  if (DEBUG) console.log(`${stamp()} 客户端连接错误：${error.code || error.message}`);
  if (!socket.destroyed) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
});
// 浏览器复用空闲连接的瞬间桥接恰好把它关掉，POST 会以「Failed to fetch」失败（GET 浏览器会自动重发，POST 不会）：
// 把空闲连接保得比浏览器久一些，这个竞态就不会发生
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
// 桥接是本机常驻进程：某个请求里没兜住的异常打出来即可，不能让整个桥接倒下、页面从此「Failed to fetch」
process.on("uncaughtException", error => console.error(`${stamp()} 桥接内部错误（已忽略）：`, error));
process.on("unhandledRejection", error => console.error(`${stamp()} 桥接内部错误（已忽略）：`, error));
// Ctrl+C、关掉窗口、结束进程时 Node 默认直接退出，不发 exit 事件：还在跑的指令与后台指令（开发服务器之类）就留在了后台占着端口。
// 接住这几个信号走一遍正常退出，exit 里的收尾（见 server/work/shell.js）才会执行
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) process.on(signal, () => process.exit(signal === "SIGINT" ? 130 : 0));
server.listen(PORT, HOST, () => {
  try {
    STORE.claimRoot();
    process.on("exit", STORE.releaseRoot);
    TIMERS.sync();
  } catch (error) {
    console.error(String(error.message || error));
    process.exit(1);
  }
  const address = `http://${HOST}:${PORT}`;
  console.log(
    `\n  言 · 本机桥接${APP_VERSION ? `  v${APP_VERSION}` : ""}\n  页面    ${address}\n  存储    ${STORE.paths().root}\n${PROXY ? `  代理    ${PROXY.replace(/\/\/[^@/]*@/, "//")}\n` : ""}`
  );
  console.log("  请保持此窗口开启；关闭后页面刷新、模型转发、联网与执事都会停止。按 Ctrl+C 退出。");
  console.log("  此窗口不会显示 API Key。\n");
  if (exitWithPage) {
    idle.touch();
    setInterval(() => {
      if (!idle.idle() || WORK.backgroundRunning() || CHATS.working() || ENV.busy() || SKILLS.busy() || CHECKPOINTS.busy()) return;
      USAGE.flush();
      console.log(`${stamp()} 页面都已关闭，桥接退出`);
      process.exit(0);
    }, 1000).unref();
  }
  if (OPEN_PAGE) openUrl(address);
});
