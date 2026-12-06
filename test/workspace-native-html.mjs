// 工作区（以及卷宗、正文链接的整页）里的本机网页按浏览器原生方式打开：每次预览有自己的一份本机来源，
// 站点根就是网页所在那一层。这条用例不逐条断言「某条规则生效」，而是同一层目录另起一个普通静态服务作参照，
// 两处各量同一组事实比相等——相对与站点根资源、模块、存储、Cookie、Worker、跨源取件都该一样；
// 再把「预览该比浏览器严的地方」单独验掉：取件只在这一层、网页够不着桥接、不能把言顶掉。
import { once } from "node:events";
import { mkdirSync, readFileSync, renameSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PAGE, WORK, check, connect, sleep } from "./lib.mjs";

const root = `${WORK}/网页样本`,
  pages = `${root}/子页`,
  outside = `${WORK}/其它素材`,
  probeFile = "探针页面.html",
  largeFile = "长页.html",
  draftFile = "便签.html";
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const svg = width =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="16"><rect width="${width}" height="16" fill="red"/></svg>`;
mkdirSync(pages, { recursive: true });
mkdirSync(outside, { recursive: true });
for (const [file, content] of [
  [`${root}/共享.css`, ":root { --shared: project-css }"],
  [`${root}/根样式.css`, ":root { --root: root-css }"],
  [`${root}/共享脚本.js`, 'window.sharedClassic = "project-classic";'],
  [`${root}/根脚本.js`, 'window.rootClassic = "root-classic";'],
  [`${root}/共享模块.js`, 'export const part = "project-module";'],
  [`${root}/根模块.js`, 'export const part = "root-module";'],
  [`${root}/共享.svg`, svg(53)],
  [`${root}/根数据.json`, '{"value":"root-json"}'],
  [`${root}/index.html`, "<!doctype html><title>根首页</title><p>根首页</p>"],
  [`${pages}/页 样式.css`, ":root { --sibling: page-css }"],
  [`${pages}/页脚本.js`, 'window.pageClassic = "page-classic";'],
  [`${pages}/页模块.js`, 'export const part = "page-module";'],
  [
    `${pages}/入口.js`,
    'import { part as page } from "./页模块.js"; import { part as shared } from "../共享模块.js"; import { part as root } from "/根模块.js"; window.probeModule = { page, shared, root };'
  ],
  [`${pages}/数据.json`, '{"value":"project-json"}'],
  [`${pages}/credentials.json`, '{"value":"fixture-only"}'],
  [`${pages}/.hidden.json`, '{"value":"fixture-only"}'],
  [`${pages}/页 图.svg`, svg(42)],
  [`${outside}/外部图.svg`, svg(64)],
  [
    `${pages}/框内.html`,
    `<!doctype html><meta charset="utf-8"><title>框内页</title><img src="./页%20图.svg">
<script>const tell = width => { window.__proof = { width }; };
const image = document.querySelector("img");
if (image.complete) tell(image.naturalWidth);
else { image.onload = () => tell(image.naturalWidth); image.onerror = () => tell(0); }</script>`
  ],
  // 空模块：只验 MIME 与 instantiateStreaming 这一步，不验 wasm 的内容
  [`${pages}/模块.wasm`, Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])]
]) {
  writeFileSync(file, content);
}
symlinkSync(path.resolve(outside), `${pages}/外部链接`, process.platform === "win32" ? "junction" : "dir");
// 单件上限用的样本：截断出一个体积过线的视频，不写真字节，建与删都只在元数据上。
const bigVideo = `${pages}/大视频.mp4`;
writeFileSync(bigVideo, "");
truncateSync(bigVideo, 257 * 1024 * 1024);

// 参照：同一层目录的普通静态服务。它只做「把文件按类型送出去」，没有任何额外规矩——
// 浏览器打开一份本机网页，拿到的就该是这个样子。
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm"
};
const reference = createServer((req, res) => {
  const rel = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname).replace(/^\/+/, "") || "index.html";
  const file = path.resolve(root, rel);
  let body = null;
  try {
    body = readFileSync(file);
  } catch {}
  if (!body) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("未找到");
  }
  res.writeHead(200, { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream" });
  res.end(body);
});
reference.listen(0, "127.0.0.1");
await once(reference, "listening");
const referenceRoot = `http://127.0.0.1:${reference.address().port}`;

// 站外地址：跨源取件的对照点，允许普通跨域读，并记实际到达的请求
const networkHits = [];
const unrelated = createServer((req, res) => {
  networkHits.push(req.url);
  const image = req.url === "/image.svg";
  res.writeHead(200, { "Access-Control-Allow-Origin": "*", "Content-Type": image ? "image/svg+xml" : "application/json" });
  res.end(image ? svg(75) : '{"value":"unrelated-json"}');
});
unrelated.listen(0, "127.0.0.1");
await once(unrelated, "listening");
const other = `http://127.0.0.1:${unrelated.address().port}`;

// 探针页：同一份文件由预览与参照各出一份，量同一组事实。?ref=1 的那一份不做「顶掉顶层」那一步——
// 它没有沙箱，真会把言换掉——其余完全一样。
const probePage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>网页探针</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="./页%20样式.css"><link rel="stylesheet" href="../共享.css"><link rel="stylesheet" href="/根样式.css">
<script src="./页脚本.js"></script><script src="../共享脚本.js"></script><script src="/根脚本.js"></script>
<script type="module" src="./入口.js"></script>
</head><body>
<img id="img-page" src="./页%20图.svg"><img id="img-shared" src="../共享.svg"><img id="img-root" src="/共享.svg"><img id="img-ext" src="${other}/image.svg">
<iframe id="child" src="./框内.html" hidden></iframe>
<script>
const width = image => image.decode().then(() => image.naturalWidth, () => 0);
const read = url => fetch(url, { credentials: "omit" }).then(res => res.json()).then(data => data.value, error => "fail:" + error.name);
const attempt = run => { try { return run(); } catch (error) { return "throw:" + error.name; } };
addEventListener("load", async () => {
  const style = getComputedStyle(document.documentElement), child = document.querySelector("#child");
  const images = {};
  for (const name of ["page", "shared", "root", "ext"]) images[name] = await width(document.getElementById("img-" + name));
  const blobUrl = URL.createObjectURL(new Blob([${JSON.stringify(svg(86))}], { type: "image/svg+xml" }));
  const blobImage = new Image();
  blobImage.src = blobUrl;
  const idb = await new Promise(resolve => {
    try {
      const open = indexedDB.open("probe-store", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("s");
      open.onsuccess = () => { open.result.close(); resolve(true); };
      open.onerror = () => resolve("error");
      setTimeout(() => resolve("timeout"), 3000);
    } catch (error) { resolve("throw:" + error.name); }
  });
  const worker = await new Promise(resolve => {
    try {
      const thread = new Worker(URL.createObjectURL(new Blob(["postMessage(1)"], { type: "text/javascript" })));
      thread.onmessage = () => resolve(true);
      thread.onerror = () => resolve("error");
      setTimeout(() => resolve("timeout"), 3000);
    } catch (error) { resolve("throw:" + error.name); }
  });
  const result = {
    path: location.pathname,
    base: new URL(document.baseURI).pathname,
    css: { sibling: style.getPropertyValue("--sibling").trim(), shared: style.getPropertyValue("--shared").trim(), root: style.getPropertyValue("--root").trim() },
    classic: { page: window.pageClassic, shared: window.sharedClassic, root: window.rootClassic },
    module: window.probeModule,
    json: { rel: await read("./数据.json"), root: await read("/根数据.json") },
    images,
    blob: await width(blobImage),
    storage: attempt(() => { localStorage.setItem("probe", "v"); return localStorage.getItem("probe"); }),
    session: attempt(() => { sessionStorage.setItem("probe", "v"); return sessionStorage.getItem("probe"); }),
    cookie: attempt(() => { document.cookie = "wsprobe=1; path=/"; return document.cookie.includes("wsprobe=1"); }),
    wasm: await WebAssembly.instantiateStreaming(fetch("./模块.wasm")).then(() => true, error => "fail:" + error.name),
    idb, worker,
    child: { readable: attempt(() => !!child.contentDocument), title: attempt(() => child.contentDocument.title), width: attempt(() => child.contentWindow.__proof?.width) },
    external: await read("${other}/data.json"),
    parentReading: attempt(() => parent.document.title),
    top: attempt(() => top === window)
  };
  result.history = attempt(() => { history.pushState({}, "", "?probe=1"); const ok = location.search === "?probe=1"; history.replaceState({}, "", location.pathname); return ok; });
  parent.postMessage({ type: "ws-html-probe", data: result }, "*");
  if (!new URLSearchParams(location.search).has("ref")) attempt(() => { top.location.href = "about:blank"; });
});
</script></body></html>`;
writeFileSync(`${pages}/${probeFile}`, probePage);
// 未保存草稿与长页各带一枚回话：整份正文都到了，末尾文字才在
const notePage = tail => `<!doctype html><html><head><meta charset="utf-8"><title>便签</title></head><body>
<img id="pic" src="./页%20图.svg"><p id="tail">${tail}</p>
<script>const tell = width => parent.postMessage({ type: "ws-html-note", tail: document.getElementById("tail").textContent, width }, "*");
const image = document.getElementById("pic");
image.decode().then(() => tell(image.naturalWidth), () => tell(0));</script></body></html>`;
const diskNote = notePage("磁盘上的便签");
writeFileSync(`${pages}/${draftFile}`, diskNote);
writeFileSync(
  `${pages}/${largeFile}`,
  `<!doctype html><html><head><meta charset="utf-8"><title>长页</title></head><body><p id="tail">长页的末尾</p><!--${"x".repeat(2050000)}-->
<script>addEventListener("load", () => parent.postMessage({ type: "ws-html-large", tail: document.getElementById("tail").textContent }, "*"));</script></body></html>`
);

const preview = { id: "", url: "" };
let browser;
try {
  browser = await connect();
  const { send, evalJs, waitFor } = browser;
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = async selector => {
    const node = query(selector);
    await waitFor(`!!${node}`);
    await evalJs(`${node}.click(); true`);
  };
  const frameSelector = "#fileViewerStage iframe";
  const editor = query("#fileViewerStage textarea.work-file-editor");
  await send("Page.navigate", { url: PAGE });
  // 预览页与参照页都往言的页面回话；按来源分开，谁的算谁的
  await evalJs(`window.probe = {}; addEventListener("message", event => {
    const type = event.data?.type;
    if (!type || !String(type).startsWith("ws-html-")) return;
    const frame = ${query(frameSelector)}, ref = ${query("#referenceFrame")};
    if (frame && event.source === frame.contentWindow) { probe.preview ||= {}; probe.preview[type] = event.data; }
    else if (ref && event.source === ref.contentWindow) { probe.reference ||= {}; probe.reference[type] = event.data; }
  }); true`);
  const proof = async (label, type = "ws-html-probe") => {
    try {
      await waitFor(`!!probe.preview?.[${JSON.stringify(type)}]`, 20000);
    } catch (error) {
      const stage = await evalJs(`${query("#fileViewerStage")}?.innerHTML.slice(0, 400)`);
      throw Error(`${label}没有回话：${stage}`, { cause: error });
    }
    return evalJs(`probe.preview[${JSON.stringify(type)}]`);
  };
  const open = async name => {
    await evalJs("probe.preview = {}; true");
    await click(`[data-work-file$="/${name}"]`);
  };

  await evalJs(`document.querySelector('#newChat').click(); __yanState().settings.pendingWorkdir = ${JSON.stringify(root)}; true`);
  await click("#stagePin");
  await click("#stageWorkBtn");
  await click('[data-work-dir$="/子页"]');

  // 一、与普通静态服务逐项对照：同一份探针页两边各开一份
  await evalJs(`(() => {
    const frame = document.createElement("iframe");
    frame.id = "referenceFrame";
    frame.style.cssText = "position:fixed;left:-9999px;top:0;width:900px;height:600px";
    frame.src = ${JSON.stringify(`${referenceRoot}/子页/${probeFile}?ref=1`)};
    document.body.append(frame);
    return true;
  })()`);
  await open(probeFile);
  await proof("探针页");
  await waitFor("!!probe.reference?.['ws-html-probe']", 20000);
  const [ours, theirs] = await evalJs("[probe.preview['ws-html-probe'].data, probe.reference['ws-html-probe'].data]");
  for (const key of Object.keys(theirs)) {
    const same = JSON.stringify(ours[key]) === JSON.stringify(theirs[key]);
    check(`与普通静态服务一致：${key}`, same, same ? "" : JSON.stringify({ 预览: ours[key], 参照: theirs[key] }));
  }
  check("预览框与言不同源，读不到言的页面", ours.parentReading === "throw:SecurityError", JSON.stringify(ours.parentReading));
  // 对照相等也可能是两边都坏；再把这几个实值钉住，确认真东西到了
  check(
    "预览这一份的样式、脚本与模块都真的生效",
    JSON.stringify(ours.css) === '{"sibling":"page-css","shared":"project-css","root":"root-css"}' &&
      JSON.stringify(ours.classic) === '{"page":"page-classic","shared":"project-classic","root":"root-classic"}' &&
      JSON.stringify(ours.module) === '{"page":"page-module","shared":"project-module","root":"root-module"}',
    JSON.stringify({ css: ours.css, classic: ours.classic, module: ours.module })
  );
  check(
    "预览这一份的图（含站点根与站外）都解码了",
    JSON.stringify(ours.images) === '{"page":42,"shared":53,"root":53,"ext":75}' && ours.blob === 86,
    JSON.stringify({ images: ours.images, blob: ours.blob })
  );
  check(
    "预览这一份取得了同源与站点根的 JSON、站外的数据",
    ours.json?.rel === "project-json" && ours.json?.root === "root-json" && ours.external === "unrelated-json" && networkHits.length >= 2,
    JSON.stringify({ json: ours.json, external: ours.external, hits: networkHits })
  );
  check(
    "预览这一份的存储、Cookie、IndexedDB、Worker 都能用",
    ours.storage === "v" && ours.session === "v" && ours.cookie === true && ours.idb === true && ours.worker === true,
    JSON.stringify({ storage: ours.storage, session: ours.session, cookie: ours.cookie, idb: ours.idb, worker: ours.worker })
  );
  check("WASM 按浏览器认的类型送出（instantiateStreaming 能过）", ours.wasm === true, JSON.stringify(ours.wasm));
  check(
    "网页自己嵌的框照同一层取件，改址也不用重载",
    ours.child?.readable === true && ours.child?.title === "框内页" && ours.child?.width === 42 && ours.history === true,
    JSON.stringify({ child: ours.child, history: ours.history })
  );

  // 二、预览该比浏览器严的地方：取件只在这一层目录之内
  const origin = new URL(await evalJs(`document.querySelector(${JSON.stringify(frameSelector)}).src`)).origin;
  const sandbox = await evalJs(`[...document.querySelector(${JSON.stringify(frameSelector)}).sandbox].join(" ")`);
  check(
    "预览框给足网页该有的许可，但不给顶层导航",
    sandbox.includes("allow-same-origin") && sandbox.includes("allow-modals") && !sandbox.includes("allow-top-navigation"),
    sandbox
  );
  const status = (route, init) =>
    fetch(origin + route, init)
      .then(res => res.status)
      .catch(() => 0);
  check("不取点文件", (await status("/子页/.hidden.json")) === 404);
  check("不取机密文件名", (await status("/子页/credentials.json")) === 404);
  check("不取这一层之外的件", (await status("/其它素材/外部图.svg")) === 404);
  check("不跟指向层外的目录链接", (await status("/子页/外部链接/外部图.svg")) === 404);
  check("绕路的写法也解不出层外的件", (await status("/子页/..%2f..%2f其它素材/外部图.svg")) === 404);
  check("超过单件上限的不给", (await status("/子页/大视频.mp4", { method: "HEAD" })) === 404);
  check(
    "WASM 的 Content-Type 是 application/wasm",
    (await fetch(`${origin}/子页/模块.wasm`)
      .then(res => res.headers.get("content-type"))
      .catch(() => "")) === "application/wasm"
  );
  check(
    "站点根落到那一层的首页",
    await fetch(`${origin}/`)
      .then(res => res.text())
      .then(text => text.includes("根首页"))
      .catch(() => false)
  );
  check(
    "网页够不着桥接的接口",
    (await new Promise(resolve => {
      const call = request({ host: "127.0.0.1", port: new URL(PAGE).port, path: "/api/bootstrap", headers: { Origin: origin } }, res => {
        res.resume();
        resolve(res.statusCode);
      });
      call.on("error", () => resolve(0));
      call.end();
    })) === 403
  );
  check(
    "不认别的域名解析过来的请求（防 DNS 重绑定）",
    (await new Promise(resolve => {
      const call = request(
        { host: "127.0.0.1", port: new URL(origin).port, path: encodeURI("/子页/数据.json"), headers: { Host: "elsewhere.example" } },
        res => {
          res.resume();
          resolve(res.statusCode);
        }
      );
      call.on("error", () => resolve(0));
      call.end();
    })) === 421
  );
  // 探针页在被框住时试过把顶层换成 about:blank；沙箱不给 allow-top-navigation，言这一页原样还在
  await sleep(300);
  check("网页顶不掉言", (await evalJs("location.href")) === PAGE);

  // 三、长页整份到了（不吃旧预览的 200 万字上限）
  await open(largeFile);
  const large = await proof("长页", "ws-html-large");
  check("长页完整显示末尾文字", large.tail === "长页的末尾", large.tail);

  // 四、未保存的草稿
  await open(draftFile);
  const disk = await proof("磁盘上的便签", "ws-html-note");
  check("短页先显示磁盘原文", disk.tail === "磁盘上的便签", disk.tail);
  await click("[data-work-edit]");
  await waitFor(`!!${editor} && !${query(frameSelector)}`);
  await evalJs(`(() => {
    const field = ${editor};
    field.value = field.value.replace("磁盘上的便签", "尚未保存的便签");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  })(); true`);
  await evalJs("probe.preview = {}; true");
  await click('[data-work-raw="false"]');
  const draft = await proof("草稿", "ws-html-note");
  check("草稿预览显示未保存的正文", draft.tail === "尚未保存的便签", draft.tail);
  check("草稿预览按同一层取相对图片", draft.width === 42, draft.width);
  check("预览草稿不改写磁盘原件", readFileSync(`${pages}/${draftFile}`, "utf8") === diskNote);
  const draftUrl = await evalJs(`document.querySelector(${JSON.stringify(frameSelector)}).src`);
  renameSync(`${pages}/${draftFile}`, `${pages}/移走的便签.html`);
  await click('[data-work-raw="true"]');
  await waitFor(`!!${editor}`);
  await sleep(300);
  // 从 Node 这头取：浏览器的 fetch 因跨源读不到预览的响应，分不清「还活着」与「来源已撤」
  check(
    "切回源码即撤掉上一份草稿的地址",
    (await fetch(draftUrl)
      .then(res => res.status)
      .catch(() => 0)) === 0
  );
  await evalJs("probe.preview = {}; true");
  await click('[data-work-raw="false"]');
  const detached = await proof("原件移走后的草稿", "ws-html-note");
  check("原件移走也能预览未保存稿和相对图片", detached.tail === "尚未保存的便签" && detached.width === 42, JSON.stringify(detached));

  // 五、离页时撤销
  const closeBeforeUnload = await evalJs(`(() => {
    const fetchBefore = window.fetch;
    window.previewCloses = [];
    window.fetch = async (url, init) => {
      const close = url === "/api/work/html-preview/close";
      if (close) previewCloses.push({ keepalive: init.keepalive, status: 0 });
      const response = await fetchBefore(url, init);
      if (close) previewCloses.at(-1).status = response.status;
      return response;
    };
    window.dispatchEvent(new Event("beforeunload"));
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    return previewCloses.length;
  })()`);
  check("可能取消的离页与进入往返缓存不撤销预览", closeBeforeUnload === 0, closeBeforeUnload);
  const closeOnPagehide = await evalJs(`(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    return previewCloses.length === 1 && previewCloses[0].keepalive === true;
  })()`);
  check("真正离页只发送一次 keepalive 撤销请求", closeOnPagehide === true);
  if (closeOnPagehide) await waitFor("previewCloses[0].status === 200");

  // 六、言自己的入口页：样式与脚本都由桥接现拼，静态预览拿不到，那就该落到「等候本机桥接」一页
  const bridge = `http://127.0.0.1:${new URL(PAGE).port}`;
  Object.assign(
    preview,
    await fetch(`${bridge}/api/work/html-preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workdir: repo, path: path.join(repo, "web/index.html") })
    }).then(res => res.json())
  );
  await send("Page.navigate", { url: preview.url });
  await waitFor(`document.documentElement.dataset.bridge === "waiting"`, 8000);
  const gate = await evalJs(`(() => {
    const shown = [...document.body.children].filter(node => getComputedStyle(node).display !== "none");
    return { ids: shown.map(node => node.id || node.tagName), text: document.querySelector("#bridgeGate").textContent.trim() };
  })()`);
  check(
    "言自己的入口页在预览里落到「等候本机桥接」，不摊一页裸 HTML",
    gate.ids.length === 1 && gate.ids[0] === "bridgeGate" && /等候本机桥接/.test(gate.text),
    JSON.stringify(gate)
  );
} finally {
  browser?.close();
  for (const server of [reference, unrelated]) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  if (preview.id)
    await fetch(`http://127.0.0.1:${new URL(PAGE).port}/api/work/html-preview/close`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: preview.id })
    }).catch(() => {});
}
