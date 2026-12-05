// 用真实工作区入口检查隔离 iframe 里解码出的图，而不只检查 src 被改写。
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ARCHIVE, PAGE, check, connect } from "./lib.mjs";

const root = `${ARCHIVE}/网页样本`,
  pages = `${root}/子页`,
  outside = `${ARCHIVE}/其它图片`,
  file = `${pages}/预览.html`,
  svg = '<svg xmlns="http://www.w3.org/2000/svg" width="42" height="16"><rect width="42" height="16" fill="red"/></svg>';
mkdirSync(pages, { recursive: true });
writeFileSync(`${pages}/页 图.svg`, svg);
writeFileSync(`${root}/共享.svg`, svg);
mkdirSync(outside, { recursive: true });
writeFileSync(`${outside}/仅在工作区之外.svg`, svg);
symlinkSync(path.resolve(outside), `${pages}/边界链接`, process.platform === "win32" ? "junction" : "dir");
const source = `<!doctype html><html><head><title>图片预览</title></head><body>
<img id="sibling" src="./页%20图.svg?v=2"><img id="parent" src="../共享.svg">
<img src="../../其它图片/仅在工作区之外.svg"><img src="边界链接/仅在工作区之外.svg"><img src="不存在.svg">
<script>
Promise.all([...document.images].map(image => image.decode().then(() => image.naturalWidth, () => 0))).then(widths => {
  let isolated = false;
  try { void parent.localStorage; } catch { isolated = true; }
  parent.postMessage({ type: 'html-image-check', widths, isolated, title: document.title }, '*');
});
</script></body></html>`;
writeFileSync(file, source);
const { send, evalJs, waitFor, close } = await connect();
const select = (kind, name) => `[data-work-${kind}$="/${name}"]`;
const click = async selector => {
  await waitFor(`!!document.querySelector(${JSON.stringify(selector)})`);
  await evalJs(`document.querySelector(${JSON.stringify(selector)}).click(); true`);
};
const proof = n => waitFor(`window.imageChecks.length >= ${n}`).then(() => evalJs(`window.imageChecks[${n - 1}]`));
try {
  await send("Page.navigate", { url: PAGE });
  await evalJs(`window.imageChecks = []; addEventListener('message', e => {
    if (e.source === document.querySelector('#fileViewerStage iframe')?.contentWindow && e.data?.type === 'html-image-check') imageChecks.push(e.data);
  }); true`);
  // 绑定子夹为工作区根，让上一级的图片确实在边界外，而不是仍在默认卷宗根内。
  await evalJs(`document.querySelector('#newChat').click(); __yanState().settings.pendingWorkdir = ${JSON.stringify(root)}; true`);
  await click("#stagePin");
  await click("#stageWorkBtn");
  await click(select("dir", "子页"));
  await click(select("file", "预览.html"));
  const disk = await proof(1);
  check("工作区 HTML 以原件所在目录解析同级和上级图片", String(disk.widths.slice(0, 2)) === "42,42", JSON.stringify(disk));
  check("不存在和越出工作区的图片不载入，经过目录链接也不例外", String(disk.widths.slice(2)) === "0,0,0", JSON.stringify(disk));
  check("带本地图的预览仍与父页隔离", disk.isolated);
  await click("[data-work-edit]");
  await waitFor(`!!document.querySelector('#fileViewerStage textarea.work-file-editor')`);
  await evalJs(
    `(() => { const editor = document.querySelector('#fileViewerStage textarea.work-file-editor'); editor.value = editor.value.replace('图片预览', '未保存的预览'); editor.dispatchEvent(new Event('input', { bubbles: true })); })(); true`
  );
  await click('[data-work-raw="false"]');
  const draft = await proof(2);
  check(
    "未保存的 HTML 草稿沿用原件的图片相对路径",
    draft.title === "未保存的预览" && String(draft.widths) === "42,42,0,0,0",
    JSON.stringify(draft)
  );
  check("预览不改动 HTML 原件", readFileSync(file, "utf8") === source);
} finally {
  close();
}
