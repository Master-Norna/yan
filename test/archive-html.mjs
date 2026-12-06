// 卷宗里的本机网页由浏览器照原件加载：根是卷宗，相对资源从网页所在目录算、只取卷宗内，网页在隔离框里运行。
import { mkdirSync, writeFileSync } from "node:fs";
import { ARCHIVE, PAGE, check, connect, sleep } from "./lib.mjs";

const root = `${ARCHIVE}/网页样本`,
  pages = `${root}/子页`,
  outside = `${ARCHIVE}/其它图片`,
  file = `${pages}/预览.html`,
  svg = '<svg xmlns="http://www.w3.org/2000/svg" width="42" height="16"><rect width="42" height="16" fill="red"/></svg>';
mkdirSync(pages, { recursive: true });
mkdirSync(outside, { recursive: true });
writeFileSync(`${pages}/页 图.svg`, svg);
writeFileSync(`${root}/共享.svg`, svg);
writeFileSync(`${outside}/卷宗内.svg`, svg);
const source = `<!doctype html><html><head><title>卷宗网页</title></head><body>
<img src="./页%20图.svg?v=2"><img src="../共享.svg"><img src="../../其它图片/卷宗内.svg"><img src="../../../../越出卷宗.svg">
<iframe src="./框内.html" width="200" height="60"></iframe>
<script>
Promise.all([...document.images].map(image => image.decode().then(() => image.naturalWidth, () => 0))).then(widths => {
  let isolated = false;
  try { void parent.localStorage; } catch { isolated = true; }
  parent.postMessage({ type: 'archive-html-check', widths, isolated, title: document.title, href: location.pathname, origin: location.origin }, '*');
});
</script></body></html>`;
writeFileSync(file, source);
// 网页自己嵌的框：同一层里的子页也要载得进来。来源是网页自己那一份（站点根即卷宗），嵌入者与它同源，
// 只剩 frame-ancestors 一条要认——那一份来源只许言的页面嵌，网页里的框照旧。消息经 top 递到页面。
writeFileSync(
  `${pages}/框内.html`,
  `<!doctype html><html><head><title>框内页</title></head><body><img src="./页%20图.svg">
<script>const tell = width => top.postMessage({ type: 'archive-html-frame', title: document.title, width }, '*');
const image = document.querySelector('img');
if (image.complete) tell(image.naturalWidth);
else {
  image.onload = () => tell(image.naturalWidth);
  image.onerror = () => tell(0);
}</script></body></html>`
);
const { send, evalJs, waitFor, close } = await connect();
const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
try {
  await send("Page.navigate", { url: PAGE });
  await evalJs(`window.htmlChecks = []; addEventListener('message', e => {
    const type = e.data?.type;
    if (type !== 'archive-html-check' && type !== 'archive-html-frame') return;
    // 内层框的消息来自另一扇 window，只认类型；外层那条仍要认来源，免得别处的页混进来
    if (type === 'archive-html-check' && e.source !== document.querySelector('#fileViewerStage iframe')?.contentWindow) return;
    htmlChecks.push(e.data);
  }); true`);
  await waitFor(`typeof document.querySelector("#openLibrary")?.onclick === "function"`);
  await evalJs(`document.querySelector("#library").classList.contains("hidden") && document.querySelector("#openLibrary").click(); true`);
  const click = async selector => {
    await waitFor(`!!${query(selector)}`);
    await evalJs(`${query(selector)}.click(); true`);
  };
  await click('[data-library-dir="网页样本"]');
  await click('[data-library-dir="网页样本/子页"]');
  await click('[data-library-disk="网页样本/子页/预览.html"]');
  await waitFor(`window.htmlChecks.some(item => item.type === 'archive-html-check')`, 8000);
  const proof = await evalJs(`window.htmlChecks.find(item => item.type === 'archive-html-check')`);
  const here = new URL(PAGE);
  const at = (() => {
    try {
      return new URL(proof.origin);
    } catch {
      return null;
    }
  })();
  check(
    "卷宗网页走原生预览，站点根即卷宗、来源与言不同",
    decodeURIComponent(proof.href) === "/网页样本/子页/预览.html" && at?.hostname === "127.0.0.1" && !!at.port && at.port !== here.port,
    JSON.stringify({ href: proof.href, origin: proof.origin })
  );
  check("卷宗网页的同级、上一级与卷宗内的图都解码", String(proof.widths.slice(0, 3)) === "42,42,42", JSON.stringify(proof.widths));
  check("越出卷宗的图不载入", proof.widths[3] === 0, JSON.stringify(proof.widths));
  check("卷宗网页与父页隔离", proof.isolated && proof.title === "卷宗网页");
  await waitFor(`window.htmlChecks.some(item => item.type === 'archive-html-frame')`, 8000);
  const inner = await evalJs(`window.htmlChecks.find(item => item.type === 'archive-html-frame')`);
  check("网页自己嵌的框也能载入，框里的相对资源照同一层取", inner.title === "框内页" && inner.width === 42, JSON.stringify(inner));
  await evalJs(`document.querySelector("#fileViewerClose").click(); true`);
  await sleep(600);
  // 从 Node 这头取：浏览器的 fetch 本就因跨源读不到预览的响应，分不清「还活着但 404」与「来源已撤」
  const status = await fetch(proof.origin + proof.href)
    .then(res => res.status)
    .catch(() => 0);
  check("关掉预览，那一份来源随即撤掉", status === 0, status);
} finally {
  close();
}
