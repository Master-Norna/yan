// 新答开始时一起撤去几张 diff 页签：当前页签落到「撤除前离它最近、要留下的那张」，
// 不是拿旧数字下标套过滤后的新数组——[A, diff1, diff2（当前）, B, C] 该落到 B，而不是 C。
import { mkdirSync, writeFileSync } from "node:fs";
import { connect, check, sleep, PAGE, ARCHIVE } from "./lib.mjs";
const { send, evalJs, waitFor, close } = await connect();

const ROOT = `${ARCHIVE}/页签近邻`;
mkdirSync(ROOT, { recursive: true });
for (const name of ["a", "b", "c", "d"]) writeFileSync(`${ROOT}/${name}.md`, `# ${name.toUpperCase()}\n`);
const at = "2026-12-05T00:00:00.000Z";
const change = (id, path) => ({
  id,
  name: "write_file",
  status: "done",
  arguments: "{}",
  title: path,
  root: ROOT,
  result: "已写入",
  change: { path, added: 1, removed: 0 }
});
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
        { id: "u1", role: "user", content: "改两件。", timestamp: at },
        {
          id: "a1",
          role: "assistant",
          content: "改好了。",
          status: "complete",
          timestamp: at,
          work: true,
          steps: [change("s1", "a.md"), change("s2", "c.md")]
        }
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

const click = selector => evalJs(`document.querySelector(${JSON.stringify(selector)}).click(); true`);
const dbl = selector =>
  evalJs(`document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })); true`);
const tabNames = `[...document.querySelectorAll("#workTabs .work-tab button[role=tab]")].map(button => button.title.split(" · ")[0].split("/").pop())`;

// 先开 a.md 并固定：它是 [A, diff1, diff2, B, C] 里的那张 A
await waitFor(`!!document.querySelector('[data-work-file$="/a.md"]')`, 8000);
await dbl('[data-work-file$="/a.md"]');
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "A"`, 8000);
// 改动面：两张 diff 各双击固定，成为 diff1、diff2
await click('#stageWork [data-work-mode="changes"]');
await waitFor(`document.querySelector("#workStrips").textContent.includes("a.md")`, 8000);
await dbl('#workStrips [data-work-file$="/a.md"]');
await waitFor(`/这一答的改动/.test(document.querySelector("#fileViewerName").textContent)`, 8000);
await waitFor(`!!document.querySelector('#workStrips [data-work-file$="/c.md"]')`, 8000);
await dbl('#workStrips [data-work-file$="/c.md"]');
await waitFor(`document.querySelectorAll("#workTabs [data-work-tab]").length === 3`, 8000);
// 列表：固定 b.md、c.md 两张普通页签，排在两张 diff 之后
await click('#stageWork [data-work-mode="list"]');
await waitFor(`!!document.querySelector('[data-work-file$="/b.md"]')`, 8000);
await dbl('[data-work-file$="/b.md"]');
await waitFor(`document.querySelectorAll("#workTabs [data-work-tab]").length === 4`, 8000);
await dbl('[data-work-file$="/c.md"]');
await waitFor(`document.querySelectorAll("#workTabs [data-work-tab]").length === 5`, 8000);
// 回改动面，把第二张 diff（下标 2）设为当前
await click('#stageWork [data-work-mode="changes"]');
await click('#workTabs [data-work-tab="2"]');
await waitFor(`document.querySelector("#workTabs .work-tab.on")?.textContent.includes("c.md")`, 8000);
check(
  "五张页签，当前是第二张 diff",
  (await evalJs(`JSON.stringify(${tabNames})`)) === JSON.stringify(["a.md", "a.md", "c.md", "b.md", "c.md"]),
  await evalJs(`JSON.stringify(${tabNames})`)
);

// 新答开始：两张 diff 一起撤，当前页签落到离它最近的 b.md，而不是按旧下标跳到 c.md
await evalJs(
  `document.querySelector("#chatInput").value = "再来"; document.querySelector("#chatInput").dispatchEvent(new Event("input")); document.querySelector("#chatSend").click(); true`
);
await waitFor(`document.querySelector(".message.assistant[data-status=streaming]")`, 8000);
await waitFor(`document.querySelectorAll("#workTabs [data-work-tab]").length === 3`, 8000);
const state = await evalJs(
  `JSON.stringify({ tabs: ${tabNames}, on: document.querySelector("#workTabs .work-tab.on")?.textContent || "" })`
);
check("两张 diff 一起撤下，三张普通页签都留着", JSON.parse(state).tabs.length === 3, state);
check("当前页签落到撤除前离它最近的那张（b.md）", JSON.parse(state).on.includes("b.md"), state);

await close();
