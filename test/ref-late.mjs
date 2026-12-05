// 引用解析迟到：点开文档里的一条链接要等文件探查，等的工夫里人换了一份预览，
// 旧结果回来不该把眼前这一份顶掉，也不该从工作区跳成整页浮层。
import { mkdirSync, writeFileSync } from "node:fs";
import { connect, check, sleep, PAGE, ARCHIVE } from "./lib.mjs";
const { send, evalJs, waitFor, close } = await connect();

const ROOT = `${ARCHIVE}/迟到引用`;
mkdirSync(ROOT, { recursive: true });
writeFileSync(`${ROOT}/甲.md`, "# 甲\n\n[去乙](乙.txt)\n");
writeFileSync(`${ROOT}/乙.txt`, "乙的一份字\n");
writeFileSync(`${ROOT}/丙.md`, "# 丙\n\n丙的一份字\n");
const at = "2026-12-05T00:00:00.000Z";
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
    lastConversationId: "引用一"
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
      id: "引用一",
      title: "引用一",
      createdAt: at,
      updatedAt: at,
      workdir: ROOT,
      forks: [],
      threads: [],
      messages: [{ id: "u1", role: "user", content: "看看甲。", timestamp: at }]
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

// 打开甲.md（工作区预览），把「去乙」那条链接的 HEAD 探查挂起
await waitFor(`!!document.querySelector('[data-work-file$="/甲.md"]')`, 8000);
await evalJs(`document.querySelector('[data-work-file$="/甲.md"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "甲"`, 8000);
await evalJs(`(() => {
  const native = window.fetch;
  window.fetch = (input, init) => {
    const url = String(input);
    if (url.includes("/api/archive/file?") && url.includes(encodeURIComponent("乙.txt")) && (init?.method || "").toUpperCase() === "HEAD") {
      window.fetch = native;
      return new Promise((resolve, reject) => {
        window.__releaseRef = () => native(input, init).then(resolve, reject);
      });
    }
    return native(input, init);
  };
  return true;
})()`);
await evalJs(`document.querySelector('#fileViewerStage a[data-file="乙.txt"]').click(); true`);
await waitFor(`typeof window.__releaseRef === "function"`, 8000);

// 等的工夫里换一份看：丙.md
await evalJs(`document.querySelector('[data-work-file$="/丙.md"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "丙"`, 8000);
await evalJs(`window.__releaseRef(); true`);
await sleep(600);
const state = await evalJs(
  `JSON.stringify({ name: document.querySelector("#fileViewerStage h1")?.textContent || "", inStage: document.querySelector("#fileViewer").parentElement.id === "workContent" && document.querySelector("#fileViewer").classList.contains("in-stage"), shown: !document.querySelector("#fileViewer").classList.contains("hidden") })`
);
check("迟到的引用结果不顶掉眼前这一份", JSON.parse(state).name === "丙", state);
check("迟到的引用结果也不把工作区跳成整页浮层", JSON.parse(state).inStage && JSON.parse(state).shown, state);
check("迟到的引用没有另开页签", await evalJs(`document.querySelectorAll("#workTabs [data-work-tab]").length === 1`));

await close();
