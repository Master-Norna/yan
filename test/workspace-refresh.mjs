// 工作区刷新：切版本换改动列表、冷读接回补文件、同答再改更新已开的 diff。
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { connect, check, sleep, PAGE, ARCHIVE, CHATS } from "./lib.mjs";
const { send, evalJs, waitFor, close } = await connect();
// 工作区的实情（闭包里的变量读不到，只好看 DOM）
const workState = () =>
  evalJs(
    `JSON.stringify({ crumbs: document.querySelector("#workCrumbs")?.textContent || "", rows: [...document.querySelectorAll("#workStrips .work-row strong")].map(el => el.textContent), said: document.querySelector("#workStrips").textContent.trim().slice(0, 120) })`
  );

// 每一步在 diff 里留一条抬头提示；没记下原文的那一步另加一句说明，数步骤时把那句滤掉。
const stepNotes = `[...document.querySelectorAll("#fileViewerStage .file-viewer-note")].filter(el => !el.textContent.includes("未记录此操作的文本差异")).length`;

const ROOT = `${ARCHIVE}/刷新`;
mkdirSync(ROOT, { recursive: true });
writeFileSync(`${ROOT}/a.md`, "# A\n");
writeFileSync(`${ROOT}/b.md`, "# B\n");
writeFileSync(`${ROOT}/helper.txt`, "帮手改的\n");

const step = (id, name, path, added = 1, removed = 0) => ({
  id,
  name,
  status: "done",
  arguments: "{}",
  title: path,
  root: ROOT,
  result: "已写入",
  change: { path, added, removed }
});
const save = conversation =>
  fetch(PAGE + "api/chats/save", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ savedAt: Date.now(), conversation })
  });

// 两个版本各改一件：切过去，工作区的改动列表要换到那一版
await save({
  id: "refresh-branch",
  title: "刷新切版",
  createdAt: "2026-11-28",
  updatedAt: new Date().toISOString(),
  workdir: ROOT,
  threads: [],
  forks: [
    {
      id: "f1",
      parentId: "u1",
      createdAt: "2026-11-28",
      messages: [
        {
          id: "a2",
          role: "assistant",
          content: "另一版改好了。",
          status: "complete",
          timestamp: "2026-11-28 10:05",
          work: true,
          steps: [step("s2", "write_file", "b.md")]
        }
      ]
    }
  ],
  messages: [
    { id: "u1", role: "user", content: "改一件。", timestamp: "2026-11-28 10:00" },
    {
      id: "a1",
      role: "assistant",
      content: "这一版改好了。",
      status: "complete",
      timestamp: "2026-11-28 10:01",
      work: true,
      steps: [step("s1", "write_file", "a.md")]
    }
  ]
});

// 帮手改的件在另存的行迹里：热读前工作区是空的，接回后要补上
const coldId = "refresh-cold",
  code = createHash("sha1").update(coldId).digest("hex").slice(0, 10),
  trailDir = `${CHATS}/行迹/${code}`;
mkdirSync(trailDir, { recursive: true });
writeFileSync(
  `${trailDir}/helper.json`,
  JSON.stringify({
    reasoning: "",
    subs: {
      "sub-d1": { reasoning: "", steps: [step("h1", "write_file", "helper.txt")] }
    }
  })
);
await save({
  id: coldId,
  title: "刷新冷读",
  createdAt: "2026-11-28",
  updatedAt: new Date().toISOString(),
  workdir: ROOT,
  forks: [],
  threads: [],
  messages: [
    { id: "cu1", role: "user", content: "让帮手改一件。", timestamp: "2026-11-28 11:00" },
    {
      id: "c1",
      role: "assistant",
      content: "帮手改好了。",
      status: "complete",
      timestamp: "2026-11-28 11:01",
      work: true,
      cold: { key: "helper" },
      steps: [
        {
          id: "d1",
          name: "delegate",
          status: "done",
          arguments: "{}",
          title: "帮手改件",
          result: "回报",
          sub: { id: "sub-d1", status: "complete" }
        }
      ]
    }
  ]
});

await send("Page.navigate", { url: `${PAGE}preview.html` });
await sleep(400);
await evalJs(
  `localStorage.setItem("yan-chat-v1", JSON.stringify({ version: 5, settings: { name: "测", theme: "light", inkMotion: "off", mode: "work", activeProfileId: "p1", pendingWorkdir: ${JSON.stringify(ROOT)}, commandPolicyDefault: "auto", autoTitle: false }, profiles: [{ id: "p1", source: "custom", name: "假模型", model: "fake", baseUrl: "http://127.0.0.1:8798/v1", apiKey: "k", temperature: 0.7, maxTokens: 8192, quota: "100k", usedTokens: 0, systemPrompt: "" }], conversations: [], library: [], drafts: {} })); true`
);
await send("Page.navigate", { url: PAGE });
await waitFor(`!!document.querySelector('[data-conversation="refresh-branch"]')`, 10000);
await evalJs(`document.querySelector('[data-conversation="refresh-branch"] .history-open').click(); true`);
await waitFor(`!!document.querySelector('.message[data-message="a1"]')`, 8000);
await evalJs(`document.querySelector("#stagePin").click(); true`);
await sleep(300);
await evalJs(`document.querySelector("#stageWorkBtn").click(); true`);
await waitFor(`document.querySelector("#workCrumbs .here")?.title === ${JSON.stringify(ROOT)}`, 8000).catch(() => {});
await evalJs(`document.querySelector('#stageWork [data-work-mode="changes"]').click(); true`);
await waitFor(`document.querySelector("#workStrips").textContent.includes("a.md")`, 8000).catch(() => {});
check("改动面先列出当前这一版的件", await evalJs(`document.querySelector("#workStrips").textContent.includes("a.md")`), await workState());

// 切版本：正文换答，改动列表跟着换
await evalJs(
  `(() => { const b = document.querySelector('#messages [data-action="branch-next"]:not([disabled]), #messages [data-action="branch-prev"]:not([disabled])'); if (b) b.click(); return !!b; })()`
);
await waitFor(`document.querySelector("#workStrips").textContent.includes("b.md")`, 8000).catch(() => {});
check(
  "切版本后工作区改列新一版的件，不留在旧答",
  await evalJs(
    `document.querySelector("#workStrips").textContent.includes("b.md") && !document.querySelector("#workStrips").textContent.includes("a.md")`
  ),
  await workState()
);

// 同答再改同一件：走真实工具完成触发的 workRefreshAfterTools → workQueueRefresh → workRefresh → workPaintOpenDiff，不靠切面强刷
await evalJs(`document.querySelector("#newChat").click(); __yanState().settings.pendingWorkdir = ${JSON.stringify(ROOT)}; true`);
await waitFor(`!document.querySelector("#welcome").classList.contains("hidden") && !!document.querySelector("#welcomeInput")`, 8000);
await evalJs(
  `document.querySelector("#welcomeInput").value = "WORK_DIFF_REFRESH"; document.querySelector("#welcomeInput").dispatchEvent(new Event("input")); document.querySelector("#welcome .send-trigger").click(); true`
);
await waitFor(
  `document.querySelector("#welcome").classList.contains("hidden") && document.querySelector(".message.assistant")?.dataset.status === "streaming"`,
  8000
);
await evalJs(`document.querySelector('#stageWork [data-work-mode="changes"]').click(); true`);
await waitFor(`document.querySelector("#workStrips").textContent.includes("b.md")`, 12000);
await evalJs(
  `[...document.querySelectorAll("#workStrips [data-work-file]")].find(el => el.dataset.workFile.endsWith("/b.md")).click(); true`
);
await waitFor(
  `/这一答的改动/.test(document.querySelector("#fileViewerName")?.textContent || "") && !!document.querySelector("#fileViewerStage .change-diff")`,
  8000
);
await waitFor(`${stepNotes} === 1`, 8000);
check("diff 先显示这一答的第一笔", await evalJs(`${stepNotes} === 1`));
await evalJs(`
  window.__keptRow = document.querySelector('#workStrips [data-work-file$="/b.md"]');
  window.__keptTab = document.querySelector('#workTabs .work-tab.on');
  window.__keptDiff = document.querySelector('#fileViewerStage .change-diff .tool-diff');
  !!window.__keptRow && !!window.__keptTab && !!window.__keptDiff;
`);
// 第一笔已显示不等于假模型已收到下一轮；409 表示尚未挂起，只有成功放行才会发第二笔。
const releaseSignal = AbortSignal.timeout(12000);
for (;;) {
  const release = await fetch("http://127.0.0.1:8798/work-refresh-release", { signal: releaseSignal });
  if (release.ok) break;
  if (release.status !== 409) throw Error(`第二笔编辑放行失败：HTTP ${release.status}`);
  await sleep(120);
}
await waitFor(`${stepNotes} === 2`, 12000);
check(
  "同答再次改同一件时，开着的 diff 自动跟着换新",
  await evalJs(`${stepNotes} === 2`),
  await evalJs(`document.querySelector("#fileViewerStage").textContent.slice(0, 160)`)
);
check(
  "diff 增补新一步时保住前面旧块、文件行和页签原节点不闪烁重建",
  await evalJs(`
    document.querySelector('#workStrips [data-work-file$="/b.md"]') === window.__keptRow &&
    document.querySelector('#workTabs .work-tab.on') === window.__keptTab &&
    document.querySelector('#fileViewerStage .change-diff .tool-diff') === window.__keptDiff
  `)
);
await waitFor(`document.querySelector(".message.assistant")?.dataset.status === "complete"`, 10000);

// 模拟人在外面暂移原件，再切目录与改动面来重新取状态（活动 diff 页签不换）。
const refreshChanges = () =>
  evalJs(
    `document.querySelector('#stageWork [data-work-mode="list"]').click(); document.querySelector('#stageWork [data-work-mode="changes"]').click(); true`
  );
const missingNote = `document.querySelector("#fileViewerStage .change-diff > .file-viewer-note")?.textContent.includes("文件当前不存在")`;
renameSync(`${ROOT}/b.md`, `${ROOT}/b-away.md`);
await refreshChanges();
await waitFor(missingNote);
const selectedBefore = await evalJs(`(() => {
  const diff = document.querySelector('#fileViewerStage .change-diff .tool-diff');
  const line = [...diff.querySelectorAll('.split-diff > .i')].find(el => el.textContent === '# B1');
  if (!line) throw Error('第一笔 diff 没有新增侧的 # B1：' + diff.textContent);
  const range = document.createRange(), selection = document.getSelection();
  range.selectNodeContents(line);
  selection.removeAllRanges();
  selection.addRange(range);
  return selection.toString();
})()`);
if (selectedBefore !== "# B1") throw Error("未能选中第一笔 diff 里的 # B1");
renameSync(`${ROOT}/b-away.md`, `${ROOT}/b.md`);
await refreshChanges();
await waitFor(`!!document.querySelector('#workDocMode [data-work-current]') && !(${missingNote})`);
check(
  "原件恢复撤下前置提示，第一笔 diff 的选区仍在原块里",
  await evalJs(`window.__keptDiff.contains(document.getSelection().anchorNode) && document.getSelection().toString() === '# B1'`)
);

// 冷读接回：另存的帮手行迹取回来之后，工作区要补上帮手改的件
await evalJs(`document.querySelector('[data-conversation="refresh-cold"] .history-open').click(); true`);
await waitFor(`!!document.querySelector('.message[data-message="c1"]')`, 8000);
await evalJs(`document.querySelector('#stageWork [data-work-mode="changes"]').click(); true`);
await waitFor(`document.querySelector("#workStrips").textContent.includes("helper.txt")`, 8000).catch(() => {});
check(
  "另存的帮手行迹接回后，工作区补上帮手改的件",
  await evalJs(`document.querySelector("#workStrips").textContent.includes("helper.txt")`),
  await workState()
);

// 外部改了正看着的那一份：点刷新，预览要跟着换，不必重新点一遍文件
await evalJs(`document.querySelector('#stageWork [data-work-mode="list"]').click(); true`);
await waitFor(`!!document.querySelector('#workStrips [data-work-file$="/a.md"]')`, 8000);
await evalJs(
  `[...document.querySelectorAll("#workStrips [data-work-file]")].find(el => el.dataset.workFile.endsWith("/a.md")).click(); true`
);
await waitFor(`document.querySelector("#fileViewerName")?.textContent === "a.md" && !!document.querySelector("#fileViewerStage h1")`, 8000);
writeFileSync(`${ROOT}/a.md`, "# A\n\n外部改的。\n");
await evalJs(`document.querySelector("#stageWork [data-work-refresh]").click(); true`);
await waitFor(`document.querySelector("#fileViewerStage").textContent.includes("外部改的")`, 8000).catch(() => {});
check(
  "外部改了正看着的文件，点刷新预览跟着换，不必重新点文件",
  await evalJs(
    `document.querySelector("#fileViewerStage").textContent.includes("外部改的") && document.querySelector("#fileViewerName").textContent === "a.md"`
  ),
  await evalJs(`document.querySelector("#fileViewerStage").textContent.slice(0, 120)`)
);

// 盘上没变：刷新不重读，预览的节点原样留着
await evalJs(
  `(() => { const mark = document.createElement("i"); mark.id = "keep-mark"; document.querySelector("#fileViewerStage").appendChild(mark); return true; })()`
);
await evalJs(`document.querySelector("#stageWork [data-work-refresh]").click(); true`);
await sleep(800);
check("盘上没变时刷新不重读", await evalJs(`!!document.querySelector("#keep-mark")`));

// 列目录曾失败，旧条目已经被清掉；仍应以画面中的正文版本为参照。
const refreshList = () => evalJs(`document.querySelector("#stageWork [data-work-refresh]").click(); true`);
await evalJs(`(() => {
  const realFetch = window.fetch;
  window.fetch = (url, options) => {
    const endpoint = String(url);
    if (endpoint === "/api/archive/list" || (endpoint === "/api/bus/send" && JSON.parse(options.body).path === "/api/archive/list")) {
      window.fetch = realFetch;
      return Promise.reject(Error("test-work-list-offline"));
    }
    return realFetch(url, options);
  };
  return true;
})()`);
await refreshList();
await waitFor(`document.querySelector("#workStrips").textContent.includes("test-work-list-offline")`);
writeFileSync(`${ROOT}/a.md`, "# List recovered\n");
await refreshList();
await waitFor(`!!document.querySelector('#workStrips [data-work-file$="/a.md"]')`);
const recoveredHeading = `document.querySelector("#fileViewerStage h1")?.textContent === "List recovered"`;
await waitFor(recoveredHeading, 8000).catch(() => {});
check("目录读取失败后，恢复刷新也会更新打开的正文", await evalJs(recoveredHeading));

// 有未存的草稿：刷新不重读，稿还在（用 .txt 走整篇文本框；.md 进编辑是分块可编辑，不吃 textarea）
await evalJs(
  `[...document.querySelectorAll("#workStrips [data-work-file]")].find(el => el.dataset.workFile.endsWith("/helper.txt")).click(); true`
);
await waitFor(`document.querySelector("#fileViewerName")?.textContent === "helper.txt"`, 8000);
// workActivate 先按旧预览源画工具条、随后才换源，点一下页签让工具条落到这一份上（既有行为，与本支无关）
await evalJs(`document.querySelector("#workTabs [data-work-tab]").click(); true`);
await waitFor(`!!document.querySelector("#workDocMode [data-work-edit]")`, 8000);
await evalJs(`document.querySelector("#workDocMode [data-work-edit]").click(); true`);
await waitFor(`!!document.querySelector("#fileViewerStage .work-file-editor")`, 8000);
await evalJs(`(() => {
  const editor = document.querySelector("#fileViewerStage .work-file-editor");
  editor.value += "草稿这一行\\n";
  editor.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`);
await waitFor(`!!document.querySelector("#workTabs [data-work-save]")`, 4000);
writeFileSync(`${ROOT}/helper.txt`, "盘上换成了新内容\n");
await evalJs(`document.querySelector("#stageWork [data-work-refresh]").click(); true`);
await sleep(800);
check(
  "有未存的草稿时刷新不重读，稿还在",
  await evalJs(
    `!!document.querySelector("#fileViewerStage .work-file-editor") && document.querySelector("#fileViewerStage .work-file-editor").value.includes("草稿这一行") && !document.querySelector("#fileViewerStage .work-file-editor").value.includes("盘上换成了新内容")`
  ),
  await evalJs(`document.querySelector("#fileViewerStage .work-file-editor")?.value`)
);

await close();
