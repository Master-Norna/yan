// 桥接安全检查：Origin 门禁、工作目录必须完整限定、链接不能越出工作目录；卷宗接口不能越出卷宗目录、网页按纯文本给；沙箱在桥接这头守
import { mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, symlinkSync, existsSync, statSync } from "node:fs";
import http from "node:http";
const PORT = Number(process.env.YAN_PORT || 8797),
  BASE = `http://127.0.0.1:${PORT}`;
import { TMP } from "./lib.mjs";
const WORK = `${TMP}/link-work`,
  OUTSIDE = `${TMP}/link-outside`;
for (const dir of [WORK, OUTSIDE]) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
}
writeFileSync(`${OUTSIDE}/secret.txt`, "OUTSIDE-SECRET line\n");
writeFileSync(`${WORK}/inside.txt`, "inside line\n");
symlinkSync(OUTSIDE, `${WORK}/escape`, "junction"); // 目录 junction 不需要管理员权限
const check = (label, ok, detail = "") => console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? " — " + detail : ""}`);
// 原件直传（同页面的 bridgeUpload）：说明之后紧跟原件的字节
const upload = async (path, head, dataUrl) => {
  const json = Buffer.from(JSON.stringify(head)),
    r = await fetch(`${BASE}${path}?head=${json.length}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Buffer.concat([json, Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64")])
    });
  let data = null;
  try {
    data = await r.json();
  } catch {}
  return { status: r.status, data };
};
const post = async (path, body, headers = {}) => {
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body)
  });
  let data = null;
  try {
    data = await r.json();
  } catch {}
  return { status: r.status, data };
};
for (let i = 0; i < 40; i++) {
  try {
    await fetch(BASE + "/api/bootstrap");
    break;
  } catch {
    await new Promise(r => setTimeout(r, 250));
  }
}
// 总线：外站开不了事件流；本机别的端口的页面能开，但借总线转进去的请求照旧按它自己的来源过门禁，碰不到执事接口
{
  const root = `${TMP}/cross-site-must-not-create`;
  const url = `${BASE}/api/archive/file?file=${encodeURIComponent(`${root}/missing.txt`)}`;
  for (const site of ["cross-site", "same-site"]) {
    const response = await fetch(url, { headers: { "Sec-Fetch-Site": site } });
    check(
      `originless ${site} browser GET cannot create an archive root`,
      response.status === 403 && !existsSync(root),
      String(response.status)
    );
  }
  const webview = await post("/api/work/prepare", { workdir: WORK }, { Origin: "vscode-webview://untrusted-extension" });
  check("extension webviews are not implicitly trusted", webview.status === 403, String(webview.status));
}
// 引导会给出存储根、工作目录与 Shell：本站页面与本机脚本照旧拿得到，别的本机端口开的页面拿不到
{
  const crossPort = await fetch(`${BASE}/api/bootstrap`, { headers: { Origin: "http://127.0.0.1:9999" } });
  check("another local port cannot read the bootstrap", crossPort.status === 403, String(crossPort.status));
  await crossPort.body?.cancel();
  const own = await fetch(`${BASE}/api/bootstrap`);
  check("local scripts still get the bootstrap", own.status === 200, String(own.status));
  await own.body?.cancel();
}
const openBus = (page, origin) =>
  new Promise(resolve => {
    const events = [];
    const request = http.get(`${BASE}/api/bus?page=${page}`, { headers: { Origin: origin } }, response => {
      let buffer = "";
      response.setEncoding("utf8");
      response.on("data", chunk => {
        buffer += chunk;
        for (let at; (at = buffer.indexOf("\n\n")) >= 0; buffer = buffer.slice(at + 2)) {
          const line = buffer.slice(0, at);
          if (line.startsWith("data: ")) events.push(JSON.parse(line.slice(6)));
        }
      });
      resolve({ status: response.statusCode, events, close: () => request.destroy() });
    });
    request.on("error", () => resolve({ status: 0, events: [], close: () => {} }));
  });
{
  const foreign = await openBus("foreign-page-1", "https://evil.example");
  check("foreign origin cannot open the bus", foreign.status === 403, String(foreign.status));
  foreign.close();
  // 别的本机端口开的页面与本站不是一回事：流开不了，也借不了总线（引导会给出存储根，检索与总线都要占用桥接的资源）
  const other = "http://localhost:5173",
    crossPort = await openBus("other-port-page", other);
  check("another local port cannot open the bus", crossPort.status === 403, String(crossPort.status));
  crossPort.close();
  const own = `http://127.0.0.1:${PORT}`,
    bus = await openBus("own-page-1", own);
  check("a page on the bridge's own port opens the bus", bus.status === 200, String(bus.status));
  const sent = await post("/api/bus/send", { page: "own-page-1", id: "w1", path: "/api/store/config/load", body: "{}" }, { Origin: own });
  await new Promise(r => setTimeout(r, 300));
  const head = bus.events.find(event => event.id === "w1" && event.t === "head");
  check(
    "the bus runs a request for its own page",
    sent.status === 202 && head?.status === 200,
    JSON.stringify({ sent: sent.status, head })
  );
  const crossSend = await post(
    "/api/bus/send",
    { page: "own-page-1", id: "w2", path: "/api/store/config/load", body: "{}" },
    { Origin: other }
  );
  check("another local port cannot send through the bus", crossSend.status === 403, String(crossSend.status));
  const nested = await post("/api/bus/send", { page: "own-page-1", id: "w3", path: "/api/bus/send", body: "{}" }, { Origin: own });
  check("bus cannot be sent into itself", nested.status === 400, String(nested.status));
  const unknown = await post("/api/bus/send", { page: "no-such-page-1", id: "w4", path: "/api/bootstrap", body: "{}" });
  check("sending to a page without a stream is refused", unknown.status === 409, String(unknown.status));
  bus.close();
}
const win = process.platform === "win32",
  workdir = WORK.split("/").join(win ? "\\" : "/");
// 静态服务只给页面资源：仓库源码、测试与 .git 即使同在服务根目录，也不能被其他本地网页读走。
for (const publicPath of ["/", "/support.js", "/app.css", "/theme-boot.js", "/preview.html", "/vendor/marked.umd.js"]) {
  const response = await fetch(BASE + publicPath, { headers: { Origin: "http://127.0.0.1:9999" } });
  check(`public static asset ${publicPath} is served`, response.status === 200, String(response.status));
  await response.body?.cancel();
}
for (const privatePath of [
  "/server.js",
  "/server/chats.js",
  "/server/store.js",
  "/test/bridge-security.mjs",
  "/prompts/README.md",
  // 提示词拼进了 /support.js，不再单独给
  "/prompts/assistant.js",
  "/.git/config",
  "/package.json",
  "/vendor%5c..%5cserver.js"
]) {
  const response = await fetch(BASE + privatePath, { headers: { Origin: "http://127.0.0.1:9999" } });
  check(`private repository path ${privatePath} is hidden`, response.status === 404, String(response.status));
  await response.body?.cancel();
}
// 预览页的安全头按「这次交付的是哪一件」给：路径解码后、不分大小写地认（Windows 的文件系统本就分不出来）
for (const previewPath of ["/preview.html", "/%70review.html", ...(win ? ["/PREVIEW.HTML"] : [])]) {
  const response = await fetch(BASE + previewPath, { headers: { Origin: "http://127.0.0.1:9999" } });
  const policy = response.headers.get("content-security-policy") || "";
  check(
    `preview policy for ${previewPath}`,
    response.status === 200 && policy.includes("connect-src 'none'") && policy.includes("frame-ancestors 'self'"),
    `${response.status} ${policy.slice(0, 40)}`
  );
  await response.body?.cancel();
}
// 写坏的百分号转义是请求本身的问题：静态路径 404、接口 400，都不该报成桥接的 500
{
  const badStatic = await fetch(BASE + "/%E0%A4%A");
  check("malformed escape on a static path is a 404", badStatic.status === 404, String(badStatic.status));
  await badStatic.body?.cancel();
  const badApi = await fetch(BASE + "/api/%E0%A4%A");
  check("malformed escape under /api/ is a 400", badApi.status === 400, String(badApi.status));
  await badApi.body?.cancel();
}
// Origin 门禁
let r = await post("/api/work/run", { workdir, command: "echo hi" }, { Origin: "null" });
check("Origin: null cannot reach the work API", r.status === 403, `${r.status} ${JSON.stringify(r.data)}`);
r = await post("/api/work/run", { workdir, command: "echo hi" }, { Origin: "http://127.0.0.1:9999" });
check("other local port is rejected", r.status === 403, String(r.status));
r = await post("/api/work/run", { workdir, command: "echo hi" }, { Origin: "https://evil.example" });
check("foreign origin is rejected", r.status === 403, String(r.status));
r = await fetch(BASE + "/api/work/run", { method: "OPTIONS", headers: { Origin: "null", "Access-Control-Request-Method": "POST" } });
check("preflight from null origin is refused too", r.status === 403, String(r.status));
// 来源 null 也可能是别处网页嵌进来的沙箱 iframe：连模型转发与检索也不给它
r = await post(
  "/api/chat",
  { profile: { baseUrl: "http://192.168.1.1/v1", model: "x" }, messages: [{ role: "user", content: "x" }] },
  { Origin: "null" }
);
check("Origin: null cannot relay through the model endpoint either", r.status === 403, String(r.status));
r = await post("/api/search", { query: "x" }, { Origin: "null" });
check("Origin: null cannot use search either", r.status === 403, String(r.status));
// 模型接口的地址由调用方给：别的本机端口不能借它往内网发请求。「本站」按此刻的端口认（这份测试跑在 YAN_PORT 换过的桥接上）
for (const path of ["/api/chat", "/api/models", "/api/test", "/api/image"]) {
  r = await post(path, { profile: { baseUrl: "http://192.168.1.1/v1", model: "x" } }, { Origin: "http://127.0.0.1:9999" });
  check(`other local port cannot use ${path}`, r.status === 403, String(r.status));
  r = await post(path, {}, { Origin: `http://127.0.0.1:${PORT}` });
  check(`own origin reaches ${path} at the configured port`, r.status === 400, String(r.status));
}
r = await post("/api/work/prepare", { workdir }, { Origin: `http://127.0.0.1:${PORT}` });
check(
  "own origin passes",
  r.status === 200 && r.data.workdir.toLowerCase() === workdir.toLowerCase(),
  `${r.status} ${JSON.stringify(r.data).slice(0, 120)}`
);
r = await post("/api/chats/load", { root: "relative-chats" });
check(
  "custom chats directory requires an absolute path",
  r.status === 500 && /完整的绝对路径/.test(r.data?.error || ""),
  `${r.status} ${r.data?.error}`
);
r = await post("/api/chats/load", { root: win ? "C:\\" : "/" });
check(
  "custom chats directory refuses a disk root",
  r.status === 500 && /整个磁盘/.test(r.data?.error || ""),
  `${r.status} ${r.data?.error}`
);
// 工作目录必须完整限定
for (const bad of win ? ["\\yan-drive-relative", "/yan-drive-relative", "C:yan-relative", "foo", "./foo"] : ["foo", "./foo"]) {
  r = await post("/api/work/prepare", { workdir: bad });
  check(
    `workdir ${JSON.stringify(bad)} refused`,
    r.status === 400 && /完整的绝对路径/.test(r.data?.error || ""),
    `${r.status} ${r.data?.error}`
  );
  check(`  …and nothing was created for ${JSON.stringify(bad)}`, !existsSync(bad));
}
r = await post("/api/work/prepare", { workdir: win ? "C:\\" : "/" });
check("disk root refused", r.status === 400 && /整个磁盘/.test(r.data?.error || ""), r.data?.error);
r = await post("/api/work/prepare", { workdir: workdir + (win ? "\\" : "/") });
check("trailing separator still accepted", r.status === 200, `${r.status} ${r.data?.error || ""}`);
// 链接不能越出
r = await post("/api/work/search", { workdir, query: "OUTSIDE" });
check("search does not follow the junction out", r.status === 200 && r.data.matches.length === 0, JSON.stringify(r.data).slice(0, 160));
r = await post("/api/work/search", { workdir, query: "inside" });
check("search still finds real files", r.status === 200 && r.data.matches.length === 1, JSON.stringify(r.data).slice(0, 160));
r = await post("/api/work/list", { workdir, depth: 3 });
check(
  "list marks the link and does not descend",
  r.status === 200 && r.data.entries.includes("escape@") && !r.data.entries.some(e => e.includes("secret")),
  JSON.stringify(r.data.entries)
);
r = await post("/api/work/read", { workdir, path: "escape/secret.txt" });
check("read through the junction is refused", r.status === 400 && /越出/.test(r.data?.error || ""), `${r.status} ${r.data?.error}`);
r = await post("/api/work/write", { workdir, path: "escape/planted.txt", content: "x" });
check(
  "write through the junction is refused",
  r.status === 400 && /越出/.test(r.data?.error || "") && !existsSync(`${OUTSIDE}/planted.txt`),
  `${r.status} ${r.data?.error}`
);
r = await post("/api/work/edit", { workdir, path: "escape/secret.txt", old: "OUTSIDE", new: "X" });
check("edit through the junction is refused", r.status === 400 && /越出/.test(r.data?.error || ""), `${r.status} ${r.data?.error}`);
r = await post("/api/work/read", { workdir, path: "../link-outside/secret.txt" });
check("plain .. is refused", r.status === 400 && /越出/.test(r.data?.error || ""), `${r.status} ${r.data?.error}`);
// 放开可及范围（roam）：完整的绝对路径可以在目录之外，相对路径与链接越界照旧拒绝，整个磁盘不行
const outsideFile = `${OUTSIDE}/secret.txt`.split("/").join(win ? "\\" : "/");
r = await post("/api/work/read", { workdir, roam: true, path: outsideFile });
check(
  "roam: absolute path outside the directory is readable",
  r.status === 200 && /OUTSIDE-SECRET/.test(r.data?.text || "") && r.data.path === outsideFile,
  `${r.status} ${r.data?.error}`
);
r = await post("/api/work/read", { workdir, roam: true, path: "../link-outside/secret.txt" });
check("roam: relative .. still refused", r.status === 400 && /越出/.test(r.data?.error || ""), `${r.status} ${r.data?.error}`);
r = await post("/api/work/read", { workdir, path: outsideFile });
check(
  "without roam the same absolute path is refused",
  r.status === 400 && /越出/.test(r.data?.error || ""),
  `${r.status} ${r.data?.error}`
);
r = await post("/api/work/list", { workdir, roam: true, path: win ? "C:\\" : "/" });
check("roam: a whole disk is refused", r.status === 400, `${r.status} ${r.data?.error}`);
r = await post("/api/work/write", {
  workdir,
  roam: true,
  path: `${OUTSIDE}/planted-roam.txt`.split("/").join(win ? "\\" : "/"),
  content: "x"
});
check(
  "roam: writing outside works and reports the full path",
  r.status === 200 && existsSync(`${OUTSIDE}/planted-roam.txt`) && /planted-roam/.test(r.data?.path || ""),
  `${r.status} ${r.data?.error}`
);
// ---- 卷宗接口
const ARCHIVE = `${TMP}/security/.yan/卷宗`;
r = await upload("/api/archive/put", { name: "../escaped.txt" }, "data:text/plain;base64,aGk=");
check(
  "archive put keeps only the basename",
  r.status === 200 && r.data.path === "escaped.txt" && existsSync(`${ARCHIVE}/escaped.txt`) && !existsSync(`${TMP}/escaped.txt`),
  `${r.status} ${JSON.stringify(r.data)}`
);
r = await upload("/api/archive/put", { name: "escaped.txt" }, "data:text/plain;base64,aGk=");
check("archive put never overwrites: same name gets (2)", r.status === 200 && r.data.name === "escaped (2).txt", JSON.stringify(r.data));
r = await upload("/api/archive/put", { name: "page.html" }, "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==");
let f = await fetch(`${BASE}/api/archive/file?file=${encodeURIComponent(`${ARCHIVE}/page.html`)}`);
check(
  "archive html is served as plain text in a sandbox",
  f.status === 200 && /^text\/plain/.test(f.headers.get("content-type") || "") && f.headers.get("content-security-policy") === "sandbox",
  `${f.status} ${f.headers.get("content-type")}`
);
await upload("/api/archive/put", { name: "图.svg" }, "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=");
f = await fetch(`${BASE}/api/archive/file?file=${encodeURIComponent(`${ARCHIVE}/图.svg`)}`);
check(
  "archive svg is served as an image, still in a sandbox",
  f.status === 200 && f.headers.get("content-type") === "image/svg+xml" && f.headers.get("content-security-policy") === "sandbox",
  `${f.status} ${f.headers.get("content-type")}`
);
f = await fetch(`${BASE}/api/archive/file?file=../link-outside/secret.txt`);
check("archive file refuses a path that is not absolute", f.status === 404);
f = await fetch(`${BASE}/api/archive/file?file=${encodeURIComponent(`${ARCHIVE}/escaped.txt`)}`, {
  headers: { Origin: "https://evil.example" }
});
check("archive file refuses foreign origin", f.status === 403);
r = await post("/api/archive/list", {});
check(
  "archive list shows the files with size and mtime",
  r.status === 200 && r.data.entries.some(e => e.path === "escaped.txt" && e.size === 2 && e.modifiedAt),
  JSON.stringify(r.data?.entries?.slice(0, 3))
);
r = await post("/api/archive/remove", { path: "../link-outside/secret.txt" });
check("archive remove refuses ..", r.status === 400 && existsSync(`${OUTSIDE}/secret.txt`), `${r.status} ${r.data?.error}`);
r = await post("/api/archive/remove", { path: "escaped.txt" });
check("archive remove deletes inside", r.status === 200 && !existsSync(`${ARCHIVE}/escaped.txt`), `${r.status} ${r.data?.error}`);
// 夹与件一样挪、改名、删；但根本身不能动，夹不能挪进自己，名字不能带出一段路径
r = await post("/api/archive/remove", { path: "." });
check("archive remove refuses the root itself", r.status === 400 && existsSync(ARCHIVE), `${r.status} ${r.data?.error}`);
r = await post("/api/archive/mkdir", { name: "../跑出去" });
check("archive mkdir keeps the name to one segment", r.status === 200 && r.data.path === "跑出去" && r.data.dir, JSON.stringify(r.data));
r = await post("/api/archive/mkdir", { dir: "跑出去", name: "里层" });
r = await post("/api/archive/move", { path: "跑出去", dir: "跑出去/里层" });
check("archive move refuses a folder into itself", r.status === 400, `${r.status} ${r.data?.error}`);
r = await post("/api/archive/move", { path: "跑出去", name: "外层" });
check("archive rename renames a folder", r.status === 200 && existsSync(`${ARCHIVE}/外层/里层`), `${r.status} ${r.data?.error}`);
// 以本机程序打开：可执行的一类不开（对它们「打开」就是运行）；不存在的也不开
await upload("/api/archive/put", { name: "run.bat" }, "data:text/plain;base64,ZWNobyBoaQ==");
r = await post("/api/archive/open", { file: `${ARCHIVE}/run.bat` });
check(
  "opening with the local program refuses executables",
  r.status === 400 && /可执行/.test(r.data?.error),
  `${r.status} ${r.data?.error}`
);
r = await post("/api/archive/open", { file: `${ARCHIVE}/没有这件.docx` });
check("opening with the local program needs the file to exist", r.status === 400, `${r.status} ${r.data?.error}`);
r = await post("/api/archive/remove", { path: "外层" });
check(
  "archive remove deletes a folder with its contents",
  r.status === 200 && !existsSync(`${ARCHIVE}/外层`),
  `${r.status} ${r.data?.error}`
);
r = await post("/api/archive/list", { root: win ? "C:\\" : "/" });
check("archive root refuses a whole disk", r.status === 400, `${r.status} ${r.data?.error}`);
r = await post("/api/archive/list", { root: "relative/dir" });
check("archive root must be absolute", r.status === 400, `${r.status} ${r.data?.error}`);
r = await upload("/api/archive/put", { root: workdir, name: "in-work.txt" }, "data:text/plain;base64,aGk=");
check(
  "archive root can be redirected to another absolute directory",
  r.status === 200 && existsSync(`${WORK}/in-work.txt`),
  `${r.status} ${r.data?.error}`
);
r = await post("/api/archive/clean", { root: workdir, id: "../escape" });
check("archive clean rejects invalid scratch ids", r.status === 400 && existsSync(`${OUTSIDE}/secret.txt`), `${r.status} ${r.data?.error}`);
// ---- 工具定义过多不再静默截断
r = await post("/api/chat", {
  profile: { source: "custom", baseUrl: "http://127.0.0.1:9/v1", model: "x", apiKey: "k" },
  messages: [{ role: "user", content: "hi" }],
  tools: Array.from({ length: 129 }, (_, i) => ({
    type: "function",
    function: { name: `t${i}`, parameters: { type: "object", properties: {} } }
  }))
});
check(
  "129 tools is an explicit error, not a silent slice",
  r.status === 400 && /工具定义过多/.test(r.data?.error || ""),
  `${r.status} ${r.data?.error}`
);
// ---- 公网 IPv6 字面量能过 SSRF 校验（走到连接那一步），本机 / 映射的内网地址照样拒绝
r = await post("/api/fetch", { url: "http://[::1]:1/" });
check(
  "IPv6 loopback literal is refused as private (not sent to DNS)",
  r.status === 400 && /本机或内网/.test(r.data?.error || ""),
  `${r.status} ${r.data?.error}`
);
r = await post("/api/fetch", { url: "http://[::ffff:127.0.0.1]:1/" });
check(
  "IPv4-mapped loopback (dotted) is refused",
  r.status === 400 && /本机或内网/.test(r.data?.error || ""),
  `${r.status} ${r.data?.error}`
);
r = await post("/api/fetch", { url: "http://[::ffff:c0a8:0101]:1/" });
check(
  "IPv4-mapped 192.168.1.1 (hex) is refused",
  r.status === 400 && /本机或内网/.test(r.data?.error || ""),
  `${r.status} ${r.data?.error}`
);
r = await post("/api/fetch", { url: "http://198.18.0.1:1/" });
check(
  "a literal fake-ip address is still refused as a reserved private range",
  r.status === 400 && /本机或内网/.test(r.data?.error || ""),
  `${r.status} ${r.data?.error}`
);
r = await post("/api/fetch", { url: "http://[2001:db8::1]:1/" });
check(
  "public IPv6 literal passes the address check",
  r.status === 400 && !/本机或内网|解析/.test(r.data?.error || ""),
  `${r.status} ${r.data?.error}`
);
// ---- 停止生成要真正停掉指令：请求一中止，整棵进程树一起收
if (win) {
  const tick = `${WORK}/tick.txt`;
  const abort = new AbortController();
  const running = fetch(BASE + "/api/work/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      workdir,
      command: "1..40 | ForEach-Object { Add-Content -Path tick.txt -Value $_; Start-Sleep -Milliseconds 250 }",
      timeout: 60
    }),
    signal: abort.signal
  }).catch(() => null);
  const { readFileSync } = await import("node:fs");
  const count = () => (existsSync(tick) ? readFileSync(tick, "utf8").trim().split(/\r?\n/).length : 0);
  // 等 PowerShell 起来、写下头几行再中止
  for (let i = 0; i < 60 && count() < 2; i++) await new Promise(r => setTimeout(r, 150));
  abort.abort();
  await running;
  // 中止到整棵树真被收掉要一会儿：桥接那头要起 taskkill，忙机器上这一下就慢（platform.js 另有 750 毫秒兜底）。
  // 别在固定时刻取一次样——那会把中间的几拍当成「中止没生效」。等拍数自己停下来再判：连着一秒没新拍才算停住；
  // 一直不停的话它自己会跑到 40 拍（整条指令走完，约十秒），那时判不过。
  let after = count(),
    quiet = 0;
  for (let i = 0; i < 40 && quiet < 5 && after < 40; i++) {
    await new Promise(r => setTimeout(r, 200));
    const now = count();
    quiet = now === after ? quiet + 1 : 0;
    after = now;
  }
  check(
    "aborting the request kills the running command (no more ticks after the abort)",
    after > 0 && after < 40 && quiet >= 5,
    `${after} 拍后静了 ${quiet * 200}ms`
  );
}
// ---- 同一文件的并行修改按先后排队：两处 edit 同时到，两处改动都落地，不互相覆盖
writeFileSync(`${WORK}/race.txt`, "alpha\nbeta\n");
const edits = await Promise.all([
  post("/api/work/edit", { workdir, path: "race.txt", old: "alpha", new: "ALPHA" }),
  post("/api/work/edit", { workdir, path: "race.txt", old: "beta", new: "BETA" })
]);
{
  const { readFileSync } = await import("node:fs");
  check(
    "concurrent edits to one file both apply",
    edits.every(e => e.status === 200) && readFileSync(`${WORK}/race.txt`, "utf8") === "ALPHA\nBETA\n",
    `${edits.map(e => e.status).join(",")} ${JSON.stringify(readFileSync(`${WORK}/race.txt`, "utf8"))}`
  );
}
// ---- 指令不拿目录锁：一条长指令跑着，同一目录的写入与别的指令照常进行（对谈都落在卷宗，锁整目录会让所有对话排成一队）
{
  const long = post("/api/work/run", { workdir, command: win ? "Start-Sleep -Seconds 4" : "sleep 4" }),
    t0 = Date.now();
  await new Promise(r => setTimeout(r, 300));
  const [wrote, ran] = await Promise.all([
    post("/api/work/write", { workdir, path: "beside.txt", content: "x" }),
    post("/api/work/run", { workdir, command: "echo hi" })
  ]);
  check(
    "a running command does not hold up writes or other commands in the same dir",
    wrote.status === 200 && ran.status === 200 && Date.now() - t0 < 3500,
    `${wrote.status},${ran.status} ${Date.now() - t0}ms`
  );
  await long;
}
// ---- 沙箱（sandbox: true）：路径不出目录、机密文件不碰、指令先筛、机密环境变量不给指令；不带 sandbox 的请求照旧
writeFileSync(`${WORK}/.env`, "API_KEY=inside-secret\n");
writeFileSync(`${WORK}/plain.txt`, "API_KEY mention in a plain file\n");
mkdirSync(`${WORK}/.git`, { recursive: true });
writeFileSync(`${WORK}/.git/config`, "[core]\n");
r = await post("/api/work/run", {
  workdir,
  sandbox: true,
  command: win ? "Copy-Item plain.txt C:\\Windows\\yan-probe.txt" : "cp plain.txt /etc/yan-probe.txt"
});
check(
  "sandbox: a command mutating outside the workdir is refused with a reason",
  r.status === 400 && /沙箱拒绝.*越出/.test(r.data?.error || ""),
  `${r.status} ${r.data?.error}`
);
r = await post("/api/work/run", {
  workdir,
  sandbox: true,
  command: win ? "Copy-Item plain.txt ../probe.txt" : "cp plain.txt ../probe.txt"
});
check("sandbox: .. is refused for mutations", r.status === 400 && /沙箱拒绝/.test(r.data?.error || ""), `${r.status} ${r.data?.error}`);
// 查看则不锁目录——给电脑做检查要翻系统目录、注册表与进程，这条路必须通
r = await post("/api/work/run", { workdir, sandbox: true, command: win ? "Get-ChildItem C:\\Windows" : "ls /etc" });
check("sandbox: reading outside the workdir is allowed", r.status === 200, `${r.status} ${r.data?.error || ""}`);
r = await post("/api/work/run", { workdir, sandbox: true, command: win ? "Get-ChildItem .." : "ls .." });
check("sandbox: .. is allowed for reads", r.status === 200, `${r.status} ${r.data?.error || ""}`);
r = await post("/api/work/run", { workdir, sandbox: true, command: "curl https://example.com" });
check("sandbox: direct outbound fetch is refused", r.status === 400 && /外联/.test(r.data?.error || ""), `${r.status} ${r.data?.error}`);
r = await post("/api/work/run", { workdir, sandbox: true, command: win ? "Get-Content .env" : "cat .env" });
check(
  "sandbox: the command channel cannot read .env",
  r.status === 400 && /机密|凭据/.test(r.data?.error || ""),
  `${r.status} ${r.data?.error}`
);
r = await post("/api/work/run", {
  workdir,
  sandbox: true,
  command: win ? "Set-Content .git/config x" : "printf x > .git/config"
});
check(
  "sandbox: the command channel cannot directly write .git internals",
  r.status === 400 && /\.git 内部/.test(r.data?.error || ""),
  `${r.status} ${r.data?.error}`
);
r = await post("/api/work/run", { workdir, sandbox: false, command: win ? "Get-ChildItem .." : "ls .." });
check("without sandbox the same command runs", r.status === 200, `${r.status} ${r.data?.error}`);
r = await post("/api/work/run", {
  workdir,
  sandbox: false,
  permission: "review",
  command: win ? "Set-Content reviewed.txt ok" : "printf ok > reviewed.txt"
});
check(
  "automatic review allows ordinary work without asking",
  r.status === 200 && existsSync(`${WORK}/reviewed.txt`),
  `${r.status} ${r.data?.error || ""}`
);
r = await post("/api/work/run", {
  workdir,
  sandbox: false,
  permission: "review",
  command: win ? "Set-ExecutionPolicy Unrestricted" : "sudo true"
});
check(
  "automatic review rejects clear host risk",
  r.status === 400 && /审查拒绝/.test(r.data?.error || ""),
  `${r.status} ${r.data?.error || ""}`
);
const outsideNative = OUTSIDE.split("/").join(win ? "\\" : "/"),
  outsideReviewFile = `${outsideNative}${win ? "\\" : "/"}reviewed-outside.txt`;
r = await post("/api/work/run", {
  workdir,
  sandbox: false,
  permission: "review",
  command: win ? `Set-Content "${outsideReviewFile}" x` : `printf x > "${outsideReviewFile}"`
});
check(
  "automatic review lets a command write outside the workdir",
  r.status === 200 && existsSync(outsideReviewFile),
  `${r.status} ${r.data?.error || ""}`
);
rmSync(outsideReviewFile, { force: true });
r = await post("/api/work/write", {
  workdir,
  sandbox: false,
  permission: "review",
  roam: true,
  path: outsideReviewFile,
  content: "x"
});
check(
  "automatic review leaves file-tool reach to the roam setting",
  r.status === 200 && existsSync(outsideReviewFile),
  `${r.status} ${r.data?.error || ""}`
);
rmSync(outsideReviewFile, { force: true });
r = await post("/api/work/read", { workdir, sandbox: false, permission: "review", path: ".env" });
check("automatic review does not guard secret files (that is the sandbox's job)", r.status === 200, `${r.status} ${r.data?.error || ""}`);
if (win) {
  r = await post("/api/work/run", {
    workdir,
    sandbox: true,
    command: 'Write-Output "tok=[$env:YAN_TEST_SECRET_TOKEN] path=[$($env:PATH.Length -gt 0)]"'
  });
  check(
    "sandbox: env vars named like secrets are withheld from the command while PATH stays",
    r.status === 200 && /tok=\[\] path=\[True\]/.test(r.data?.stdout || ""),
    `${r.status} ${JSON.stringify(r.data?.stdout)}`
  );
}
r = await post("/api/work/read", { workdir, sandbox: true, path: ".env" });
check("sandbox: reading .env is refused", r.status === 400 && /机密文件/.test(r.data?.error || ""), `${r.status} ${r.data?.error}`);
r = await post("/api/work/read", { workdir, sandbox: false, path: ".env" });
check("without sandbox .env is readable", r.status === 200, `${r.status} ${r.data?.error}`);
r = await post("/api/work/write", { workdir, sandbox: true, path: ".git/config", content: "x" });
check("sandbox: writing into .git is refused", r.status === 400 && /\.git 内部/.test(r.data?.error || ""), `${r.status} ${r.data?.error}`);
r = await post("/api/work/read", { workdir, sandbox: true, path: ".git/config" });
check("sandbox: reading .git/config is fine", r.status === 200, `${r.status} ${r.data?.error}`);
r = await post("/api/work/search", { workdir, sandbox: true, query: "API_KEY" });
check(
  "sandbox: search skips secret files but still hits plain ones",
  r.status === 200 && r.data.matches.every(m => !/\.env$/.test(m.file)) && r.data.matches.some(m => /plain\.txt$/.test(m.file)),
  `${r.status} ${JSON.stringify(r.data?.matches)}`
);
r = await post("/api/work/read", {
  workdir,
  sandbox: true,
  roam: true,
  path: `${OUTSIDE.split("/").join(win ? "\\" : "/")}${win ? "\\" : "/"}secret.txt`
});
check(
  "sandbox: roam (全盘) is ignored — absolute paths outside are refused",
  r.status === 400 && /越出/.test(r.data?.error || ""),
  `${r.status} ${r.data?.error}`
);
// ---- 沙箱的宽档：审而后行、径行只守系统本身——.. 上溯写、读 .env、改 .git 内部都放行，往系统目录写仍拒
for (const permission of ["review", "auto"]) {
  r = await post("/api/work/run", {
    workdir,
    sandbox: true,
    permission,
    command: win ? "Get-Content .env | Out-Null; Set-Content ../loose-probe.txt ok" : "cat .env > /dev/null; printf ok > ../loose-probe.txt"
  });
  check(
    `loose sandbox (${permission}): .. writes and .env reads are allowed`,
    r.status === 200 && r.data.exitCode === 0,
    `${r.status} ${r.data?.error || r.data?.stderr}`
  );
  r = await post("/api/work/run", {
    workdir,
    sandbox: true,
    permission,
    command: win ? "Copy-Item plain.txt C:\\Windows\\yan-probe.txt" : "cp plain.txt /usr/yan-probe.txt"
  });
  check(
    `loose sandbox (${permission}): writing into system dirs is still refused`,
    r.status === 400 && /沙箱拒绝/.test(r.data?.error || ""),
    `${r.status} ${r.data?.error}`
  );
  r = await post("/api/work/read", { workdir, sandbox: true, permission, path: ".env" });
  check(`loose sandbox (${permission}): file tools may read .env`, r.status === 200, `${r.status} ${r.data?.error || ""}`);
}
rmSync(`${WORK}/../loose-probe.txt`, { force: true });
// ---- 预筛：问而后行发指令前问一声严的沙箱会不会拦，拦的写明原因
r = await post("/api/work/screen", { workdir, command: "curl https://example.com" });
check("screen: the strict sandbox reason is reported", r.status === 200 && /外联/.test(r.data?.why || ""), JSON.stringify(r.data));
r = await post("/api/work/screen", { workdir, command: win ? "Get-ChildItem" : "ls" });
check("screen: a harmless command passes", r.status === 200 && r.data.why === null, JSON.stringify(r.data));
// ---- 后台指令：先回头几秒的输出与编号，之后取新输出、结束它；跑着的时候别的指令不排队
{
  const loop = win
    ? "Write-Output 'bg-start'; while ($true) { Start-Sleep -Milliseconds 300 }"
    : "echo bg-start; while true; do sleep 0.3; done";
  r = await post("/api/work/run", { workdir, sandbox: true, command: loop, background: true });
  const id = r.data?.id;
  check(
    "background: returns an id with the first output while it keeps running",
    r.status === 200 && !!id && r.data.running && /bg-start/.test(r.data.stdout),
    JSON.stringify(r.data)
  );
  const quick = await post("/api/work/run", { workdir, sandbox: true, command: win ? "Write-Output side" : "echo side" });
  check(
    "background: other commands are not blocked by it",
    quick.status === 200 && /side/.test(quick.data.stdout),
    JSON.stringify(quick.data)
  );
  r = await post("/api/work/check", { id });
  check(
    "background: check reports it still running with no repeated output",
    r.status === 200 && r.data.running && !/bg-start/.test(r.data.stdout),
    JSON.stringify(r.data)
  );
  r = await post("/api/work/check", { id, stop: true });
  check("background: stop ends it", r.status === 200 && !r.data.running, JSON.stringify(r.data));
  r = await post("/api/work/check", { id: "bg-nope" });
  check("background: an unknown id is explained", r.status === 400 && /没有编号/.test(r.data?.error || ""), JSON.stringify(r.data));
}
// ---- 存储目录：配置（含 API Key）只给本站页面读写；存进去的原样读回来
{
  const outsider = await fetch(`${BASE}/api/store/config/load`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://evil.example" },
    body: "{}"
  });
  check("store config is refused to other origins", outsider.status === 403, String(outsider.status));
  r = await post("/api/store/config/save", { config: { settings: { name: "测" }, profiles: [{ id: "p", apiKey: "k" }] }, savedAt: 42 });
  check("store config saves", r.status === 200 && r.data.savedAt === 42, JSON.stringify(r.data));
  r = await post("/api/store/config/load", {});
  check(
    "store config reads back what was saved, key included",
    r.status === 200 && r.data.savedAt === 42 && r.data.config?.profiles?.[0]?.apiKey === "k",
    JSON.stringify(r.data)
  );
  // 另一个浏览器拿着旧的一份来写：不写，把磁盘上更新的那份交回去，由它合并后再写
  r = await post("/api/store/config/save", { config: { settings: { name: "旧" } }, savedAt: 50, base: 10 });
  check(
    "a config save based on an older copy is refused and handed the newer one",
    r.status === 409 && r.data.savedAt === 42 && r.data.config?.settings?.name === "测",
    JSON.stringify(r.data)
  );
  r = await post("/api/store/config/save", { config: { settings: { name: "新" } }, savedAt: 60, base: 42 });
  check("a config save based on the current copy goes through", r.status === 200 && r.data.savedAt === 60, JSON.stringify(r.data));
  const backupDir = `${TMP}/security/.yan/配置备份`;
  const backups = existsSync(backupDir) ? readdirSync(backupDir).filter(name => name.endsWith(".json")) : [];
  check(
    "a config rewrite keeps an earlier disk snapshot for recovery",
    backups.length > 0 && JSON.parse(readFileSync(`${backupDir}/${backups[0]}`, "utf8")).profiles?.[0]?.id === "p",
    JSON.stringify(backups)
  );
  // 正本与快照里都是明文 Key：POSIX 上只给本人读写（Windows 没有这套权限位，靠账户隔离，跳过这几条）
  if (!win) {
    const modeOf = file => (existsSync(file) ? (statSync(file).mode & 0o777).toString(8) : "缺");
    check(
      "the config itself is readable by its owner only",
      modeOf(`${TMP}/security/.yan/配置.json`) === "600",
      modeOf(`${TMP}/security/.yan/配置.json`)
    );
    check(
      "a snapshot and its directory are readable by its owner only",
      backups.length > 0 && modeOf(`${backupDir}/${backups[0]}`) === "600" && modeOf(backupDir) === "700",
      `${modeOf(backupDir)}/${backups.length ? modeOf(`${backupDir}/${backups[0]}`) : "缺"}`
    );
  }
}
// ---- 删除记录：别处删了的对话，迟到的旧保存不让它复活；删后又真存了（在里头说话、从备份导回）的照存
{
  const root = `${TMP}/tomb-chats`.split("/").join(win ? "\\" : "/"),
    conversation = { id: "tomb-1", title: "墓", messages: [] };
  rmSync(root, { recursive: true, force: true });
  await post("/api/chats/save", { root, savedAt: 1000, conversation });
  await post("/api/chats/delete", { root, id: "tomb-1" });
  r = await post("/api/chats/load", { root });
  check(
    "a deletion is recorded for the other browsers",
    r.status === 200 && r.data.items.length === 0 && r.data.deleted?.["tomb-1"] > 0,
    JSON.stringify(r.data)
  );
  r = await post("/api/chats/save", { root, savedAt: 2000, conversation });
  check("a stale save after the deletion does not bring it back", r.status === 410, JSON.stringify(r.data));
  r = await post("/api/chats/save", { root, savedAt: Date.now() + 1000, conversation });
  const after = await post("/api/chats/load", { root });
  check(
    "a save made after the deletion revives it and clears the record",
    r.status === 200 && after.data.items.length === 1 && !after.data.deleted?.["tomb-1"],
    JSON.stringify(after.data)
  );
  rmSync(root, { recursive: true, force: true });
}
// ---- 只认发往本机地址的请求：DNS 重绑定过来的（Host 是别的域名）一律不理；别的网站连模型转发也不能借道
{
  const status = await new Promise(resolve => {
    const request = http.request(
      { host: "127.0.0.1", port: PORT, path: "/api/bootstrap", headers: { Host: `evil.example:${PORT}` } },
      response => {
        response.resume();
        resolve(response.statusCode);
      }
    );
    request.on("error", () => resolve(0));
    request.end();
  });
  check("a request addressed to another host name is refused (DNS rebinding)", status === 421, String(status));
  r = await post(
    "/api/chat",
    { profile: { baseUrl: "http://192.168.1.1/v1", model: "x" }, messages: [{ role: "user", content: "x" }] },
    { Origin: "https://evil.example" }
  );
  check("other websites cannot relay through the model endpoint", r.status === 403, String(r.status));
}
// ---- 编码：UTF-16LE（Windows PowerShell 5.1 的 > 写出的）照读、改后仍是带 BOM 的 UTF-16；GBK 照读、不许逐字改
{
  writeFileSync(`${WORK}/u16.txt`, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("第一行\r\n第二行\r\n", "utf16le")]));
  r = await post("/api/work/read", { workdir, path: "u16.txt" });
  check(
    "utf-16 file reads as text",
    r.status === 200 && /第二行/.test(r.data.text) && r.data.encoding === "utf-16le",
    JSON.stringify(r.data)
  );
  r = await post("/api/work/edit", { workdir, path: "u16.txt", old: "第二行", new: "改过" });
  const raw = readFileSync(`${WORK}/u16.txt`);
  check(
    "editing keeps utf-16 with its BOM",
    r.status === 200 && raw[0] === 0xff && raw[1] === 0xfe && raw.subarray(2).toString("utf16le") === "第一行\r\n改过\r\n",
    JSON.stringify(r.data)
  );
  writeFileSync(`${WORK}/gbk.txt`, Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a]));
  r = await post("/api/work/read", { workdir, path: "gbk.txt" });
  check("gbk file reads as text", r.status === 200 && /你好/.test(r.data.text) && r.data.encoding === "gbk", JSON.stringify(r.data));
  r = await post("/api/work/edit", { workdir, path: "gbk.txt", old: "你好", new: "再见" });
  check("gbk file is not edited in place", r.status === 400 && /GBK/.test(r.data?.error || ""), JSON.stringify(r.data));
}
// ---- 检索：会灾难回溯的正则两秒上下即中止，桥接不被卡死
{
  writeFileSync(`${WORK}/redos.txt`, `${"a".repeat(40)}b\n`);
  const started = Date.now();
  r = await post("/api/work/search", { workdir, query: "(a+)+$", glob: "redos.txt" });
  check(
    "a catastrophic regex is cut off instead of hanging the bridge",
    r.status === 400 && /回溯/.test(r.data?.error || "") && Date.now() - started < 8000,
    `${Date.now() - started}ms ${JSON.stringify(r.data)}`
  );
}
// ---- 指令输出里大段中文：分块到达时汉字跨在两块之间，也不被劈成 �
{
  r = await post("/api/work/run", {
    workdir,
    command: win ? '1..2000 | ForEach-Object { "汉字输出第$($_)行" }' : 'for i in $(seq 1 2000); do echo "汉字输出第${i}行"; done'
  });
  check(
    "long chinese output survives chunk boundaries",
    r.status === 200 && !String(r.data.stdout).includes("�") && /第2000行/.test(r.data.stdout),
    String(r.data?.stdout || JSON.stringify(r.data)).slice(-80)
  );
}
// ---- 桥接不受理自己转出的请求：http_request / download_file 能打本机，不能借它们调桥接的执事接口、绕过请示与沙箱 ----
{
  const marker = `${WORK}/via-http.txt`,
    command = win ? `Set-Content -Path "${marker}" -Value x` : `echo x > "${marker}"`;
  for (const target of [`${BASE}/api/work/run`, `http://localhost:${PORT}/api/work/run`]) {
    r = await post("/api/http", { url: target, method: "POST", body: { workdir, command } });
    check(
      `http_request cannot reach the bridge's own API (${target})`,
      r.status === 200 && r.data.status === 403 && !existsSync(marker),
      JSON.stringify(r.data).slice(0, 200)
    );
  }
  r = await post("/api/http", {
    url: `${BASE}/api/work/run`,
    method: "POST",
    headers: { "X-Yan-Outbound": "" },
    body: { workdir, command }
  });
  check(
    "the outbound mark cannot be cleared by caller headers",
    r.status === 200 && r.data.status === 403 && !existsSync(marker),
    JSON.stringify(r.data).slice(0, 200)
  );
  r = await post("/api/work/run", {
    workdir,
    command: `curl -s -X POST http://127.0.0.1:${PORT}/api/work/run`,
    sandbox: true,
    permission: "review"
  });
  check("sandboxed command cannot call the bridge", r.status === 400 && /本机桥接/.test(r.data?.error || ""), JSON.stringify(r.data));
  // 本机别的服务照常能调：这正是 http_request 放行本机的用处
  const other = http.createServer((req, res) => res.end("local-ok")).listen(0, "127.0.0.1");
  await new Promise(resolve => other.once("listening", resolve));
  r = await post("/api/http", { url: `http://127.0.0.1:${other.address().port}/`, method: "GET" });
  check(
    "http_request still reaches other local services",
    r.status === 200 && r.data.text === "local-ok",
    JSON.stringify(r.data).slice(0, 200)
  );
  other.close();
}
// 生图也经过同一条模型出站边界：上游可正常在本机，重定向却不能借道清掉言自己的草稿。
{
  const dir = `${ARCHIVE}/.草稿/生图重定向探针`,
    marker = `${dir}/keep.txt`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(marker, "只供隔离测试");
  const relay = http
    .createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(307, { Location: `${BASE}/api/archive/clean` });
        res.end();
      });
    })
    .listen(0, "127.0.0.1");
  await new Promise(resolve => relay.once("listening", resolve));
  try {
    r = await post("/api/image", {
      profile: { baseUrl: `http://127.0.0.1:${relay.address().port}/v1`, model: "image-probe" },
      prompt: "山水"
    });
    check("生图上游重定向不能触发桥接受信操作", r.status === 403 && existsSync(marker), JSON.stringify(r.data));
  } finally {
    relay.closeAllConnections();
    await new Promise(resolve => relay.close(resolve));
  }
}
rmSync(ARCHIVE, { recursive: true, force: true });
rmSync(WORK, { recursive: true, force: true });
rmSync(OUTSIDE, { recursive: true, force: true });
