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
<script>
Promise.all([...document.images].map(image => image.decode().then(() => image.naturalWidth, () => 0))).then(widths => {
  let isolated = false;
  try { void parent.localStorage; } catch { isolated = true; }
  parent.postMessage({ type: 'archive-html-check', widths, isolated, title: document.title, href: location.pathname }, '*');
});
</script></body></html>`;
writeFileSync(file, source);
const { send, evalJs, waitFor, close } = await connect();
const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
try {
  await send("Page.navigate", { url: PAGE });
  await evalJs(`window.htmlChecks = []; addEventListener('message', e => {
    if (e.source === document.querySelector('#fileViewerStage iframe')?.contentWindow && e.data?.type === 'archive-html-check') htmlChecks.push(e.data);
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
  await waitFor(`window.htmlChecks.length > 0`, 8000);
  const proof = await evalJs(`window.htmlChecks[0]`);
  check(
    "卷宗网页走原生预览，地址按卷宗根写全",
    /^\/work-preview\/[a-f0-9]{32}\/网页样本\/子页\/预览\.html$/.test(decodeURIComponent(proof.href)),
    proof.href
  );
  check("卷宗网页的同级、上一级与卷宗内的图都解码", String(proof.widths.slice(0, 3)) === "42,42,42", JSON.stringify(proof.widths));
  check("越出卷宗的图不载入", proof.widths[3] === 0, JSON.stringify(proof.widths));
  check("卷宗网页与父页隔离", proof.isolated && proof.title === "卷宗网页");
  await evalJs(`document.querySelector("#fileViewerClose").click(); true`);
  await sleep(600);
  const status = await evalJs(`fetch(${JSON.stringify(proof.href)}).then(r => r.status).catch(() => 0)`);
  check("关掉预览，临时地址随即失效", status === 404, status);
} finally {
  close();
}
