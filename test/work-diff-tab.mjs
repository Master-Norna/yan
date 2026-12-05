// 新答开始时撤去上一答的 diff 页签：若后面还有普通页签，接着把最近的一张打开，不把内容区留成空白。
import { mkdirSync, writeFileSync } from "node:fs";
import { connect, check, sleep, PAGE, ARCHIVE } from "./lib.mjs";
const { send, evalJs, waitFor, close } = await connect();

const ROOT = `${ARCHIVE}/页签`;
mkdirSync(ROOT, { recursive: true });
writeFileSync(`${ROOT}/a.md`, "# A\n");
writeFileSync(`${ROOT}/b.md`, "# B\n");
const at = "2026-12-05T00:00:00.000Z";
const step = {
  id: "s1",
  name: "write_file",
  status: "done",
  arguments: "{}",
  title: "a.md",
  root: ROOT,
  result: "已写入",
  change: { path: "a.md", added: 1, removed: 0 }
};
const settings = {
  version: 5,
  settings: {
    name: "测",
    theme: "light",
    inkMotion: "off",
    activeProfileId: "p1",
    autoTitle: false,
    mcpServers: {},
    lastView: "chat",
    lastConversationId: "页签一"
  },
  profiles: [
    {
      id: "p1",
      source: "custom",
      name: "假模型",
      model: "fake",
      baseUrl: "http://127.0.0.1:8798/v1",
      apiKey: "k",
      temperature: 0.7,
      quota: "",
      usedTokens: 0
    }
  ],
  conversations: [
    {
      id: "页签一",
      title: "页签一",
      createdAt: at,
      updatedAt: at,
      workdir: ROOT,
      forks: [],
      threads: [],
      messages: [
        { id: "u1", role: "user", content: "改一件。", timestamp: at },
        { id: "a1", role: "assistant", content: "改好了。", status: "complete", timestamp: at, work: true, steps: [step] }
      ]
    }
  ],
  library: [],
  drafts: {}
};

await send("Page.navigate", { url: `${PAGE}preview.html` });
await sleep(400);
await evalJs(`localStorage.setItem("yan-chat-v1", ${JSON.stringify(JSON.stringify(settings))}); true`);
await send("Page.navigate", { url: PAGE });
await waitFor(`typeof document.querySelector("#openLibrary")?.onclick === "function"`, 10000);
await waitFor(`!document.querySelector("#chat").classList.contains("hidden")`, 8000);
await evalJs(`document.querySelector("#stagePin").click(); document.querySelector("#stageWorkBtn").click(); true`);
await waitFor(`!document.querySelector("#stageWork").classList.contains("hidden")`);
await waitFor(`document.querySelector("#workCrumbs .here")?.title === ${JSON.stringify(ROOT)}`, 8000);

// 先开一张普通文件页签并固定（临时页签会被下一张 diff 顶掉，固定的才留得住），再开这一答的 diff 当当前页签
await waitFor(`!!document.querySelector('[data-work-file$="/b.md"]')`, 8000);
await evalJs(`document.querySelector('[data-work-file$="/b.md"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "B"`, 8000);
await evalJs(`document.querySelector("#workTabs [data-work-tab='0']").dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); true`);
await evalJs(`document.querySelector('#stageWork [data-work-mode="changes"]').click(); true`);
await waitFor(`document.querySelector("#workStrips").textContent.includes("a.md")`, 8000);
await evalJs(`document.querySelector('#workStrips [data-work-file$="/a.md"]').click(); true`);
await waitFor(`/这一答的改动/.test(document.querySelector("#fileViewerName").textContent)`, 8000);
check("两张页签，diff 是当前那张", (await evalJs(`document.querySelectorAll("#workTabs [data-work-tab]").length`)) === 2);

// 新答开始：diff 页签撤下，固定的普通页签接着成为当前页签，内容区不留空
await evalJs(
  `document.querySelector("#chatInput").value = "再来"; document.querySelector("#chatInput").dispatchEvent(new Event("input")); document.querySelector("#chatSend").click(); true`
);
await waitFor(`document.querySelector(".message.assistant[data-status=streaming]")`, 8000);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "B"`, 8000).catch(() => {});
const state = await evalJs(
  `JSON.stringify({ tabs: document.querySelectorAll("#workTabs [data-work-tab]").length, on: document.querySelector("#workTabs .work-tab.on")?.textContent || "", viewer: !document.querySelector("#fileViewer").classList.contains("hidden"), name: document.querySelector("#fileViewerName")?.textContent || "" })`
);
check("diff 页签撤下，普通页签还在", JSON.parse(state).tabs === 1, state);
check(
  "普通页签接着成为当前页签，内容区不留空",
  JSON.parse(state).on.includes("b.md") && JSON.parse(state).viewer && JSON.parse(state).name.includes("b.md"),
  state
);

await close();
