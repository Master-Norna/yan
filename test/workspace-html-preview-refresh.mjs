// 终端结束会触发真实后台刷新：更新文件行，但不重建还填着表单的网页。
import { mkdirSync, writeFileSync } from "node:fs";
import { PAGE, WORK, check, connect } from "./lib.mjs";

const ROOT = WORK + "/网页刷新样本",
  file = ROOT + "/form.html",
  frame = 'document.querySelector("#fileViewerStage [data-work-html-preview]")',
  hint = 'document.querySelector("#fileViewerNote")?.textContent',
  page = version => `<!doctype html><meta charset="utf-8">
<input id="form" aria-label="test form">
<script>
const input = document.querySelector("#form"), version = ${JSON.stringify(version)};
function tell() { parent.postMessage({ type: "yan-html-refresh-fixture", version, value: input.value }, "*"); }
addEventListener("load", tell);
addEventListener("message", event => {
  if (event.source !== parent || event.data?.type !== "yan-html-refresh-form") return;
  if (typeof event.data.value === "string") input.value = event.data.value;
  tell();
});
</script>`;
mkdirSync(ROOT, { recursive: true });
writeFileSync(file, page("original"));

const { send, evalJs, waitFor, close } = await connect();
const click = async selector => {
  const node = "document.querySelector(" + JSON.stringify(selector) + ")";
  await waitFor("!!" + node);
  await evalJs(node + ".click(); true");
};
try {
  await send("Page.navigate", { url: PAGE });
  await evalJs("document.querySelector('#newChat').click(); __yanState().settings.pendingWorkdir = " + JSON.stringify(ROOT) + "; true");
  await click("#stagePin");
  await click("#stageWorkBtn");
  await evalJs(`addEventListener("message", event => {
    const node = ${frame};
    if (node && event.source === node.contentWindow && event.data?.type === "yan-html-refresh-fixture") window.htmlRefreshProof = event.data;
  }); true`);
  await click('[data-work-file$="/form.html"]');
  await waitFor('window.htmlRefreshProof?.version === "original"');
  await evalJs(
    `window.keptHtmlFrame = ${frame}; keptHtmlFrame.contentWindow.postMessage({ type: "yan-html-refresh-form", value: "keep this input" }, "*"); true`
  );
  await waitFor('window.htmlRefreshProof?.value === "keep this input"');

  writeFileSync(file, page("new version on disk"));
  await click(".work-rail [data-work-terminal]");
  await evalJs(
    `(() => { const form = document.querySelector("#workCommand"); form.querySelector("input").value = "echo html-refresh-fixture"; form.requestSubmit(); return true; })()`
  );
  await waitFor('document.querySelector("#workTerminalOutput")?.textContent.includes("退出码：0")');
  await waitFor(hint + '?.includes("刷新目录") || ' + frame + " !== keptHtmlFrame");
  await evalJs(`${frame}?.contentWindow.postMessage({ type: "yan-html-refresh-form" }, "*"); true`);
  check(
    "后台刷新保住网页节点及表单值，并给出重载提示",
    await evalJs(
      `${frame} === keptHtmlFrame && htmlRefreshProof.version === "original" && htmlRefreshProof.value === "keep this input" && ${hint}?.includes("刷新目录")`
    )
  );

  await click("#stageWork [data-work-refresh]");
  await waitFor('window.htmlRefreshProof?.version === "new version on disk"');
  check(
    "主动刷新才重载网页，带出新版并清掉旧提示",
    await evalJs(`${frame} !== keptHtmlFrame && htmlRefreshProof.value === "" && !${hint}?.includes("刷新目录")`)
  );
} finally {
  await close();
}
