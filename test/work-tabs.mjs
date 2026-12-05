// 工作区跟目录不跟对话：同一目录里换对话、首问从欢迎页发出，都不清页签与展开；
// 换到别的目录才清；换回来按新的一段重新开始。
import { mkdirSync, writeFileSync } from "node:fs";
import { connect, check, sleep, PAGE, ARCHIVE } from "./lib.mjs";
const { send, evalJs, waitFor, close } = await connect();

const A = `${ARCHIVE}/甲`,
  B = `${ARCHIVE}/乙`;
mkdirSync(`${A}/子`, { recursive: true });
mkdirSync(B, { recursive: true });
writeFileSync(`${A}/甲.md`, "# 甲\n");
writeFileSync(`${A}/子/深.md`, "# 深\n");
writeFileSync(`${B}/乙.md`, "# 乙\n");

const at = "2026-12-05T00:00:00.000Z";
const conversation = (id, workdir) => ({
  id,
  title: id,
  createdAt: at,
  updatedAt: at,
  workdir,
  forks: [],
  threads: [],
  messages: [{ id: `${id}-u`, role: "user", content: "……", timestamp: at }]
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
    lastConversationId: "甲一"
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
  conversations: [conversation("甲一", A), conversation("甲二", A), conversation("乙一", B), conversation("散", "")],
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

const crumb = `document.querySelector("#workCrumbs .here")?.title`;
const tabCount = `document.querySelectorAll("#workTabs [data-work-tab]").length`;
const subOpen = `document.querySelector('[data-work-dir$="/子"]')?.getAttribute("aria-expanded") === "true"`;
const follow = async path => {
  await waitFor(`${crumb} === ${JSON.stringify(path)}`, 8000).catch(() => {});
  return evalJs(`${crumb} === ${JSON.stringify(path)}`);
};
const openConversation = async id => {
  await evalJs(`document.querySelector('[data-conversation=${JSON.stringify(id)}] .history-open').click(); true`);
  await sleep(300);
};

check("开头跟着绑定目录", await follow(A));
await waitFor(`!!document.querySelector('[data-work-file$="/甲.md"]')`, 8000);
await evalJs(`document.querySelector('[data-work-file$="/甲.md"]').click(); true`);
await waitFor(`document.querySelector("#fileViewerStage h1")?.textContent === "甲"`, 8000);
await evalJs(`document.querySelector('[data-work-dir$="/子"]').click(); true`);
await waitFor(`!!document.querySelector('[data-work-file$="/子/深.md"]')`, 8000);
check("开了页签、展开了子目录", (await evalJs(tabCount)) === 1 && (await evalJs(subOpen)));

// 同一目录换一段：树、页签、正看的文件都该留着
await openConversation("甲二");
check("同一目录换对话，工作区仍在这个目录", await follow(A));
check("同一目录换对话，页签还在", (await evalJs(tabCount)) === 1, await evalJs(tabCount));
check("同一目录换对话，子目录仍展开", await evalJs(subOpen));
check(
  "同一目录换对话，正看的文件还在",
  await evalJs(
    `document.querySelector("#fileViewerStage h1")?.textContent === "甲" && !document.querySelector("#fileViewer").classList.contains("hidden")`
  )
);

// 换到别的目录：清干净的规则不变
await openConversation("乙一");
check("换到别的目录，根跟着换", await follow(B));
check("换到别的目录，页签清空", (await evalJs(tabCount)) === 0, await evalJs(tabCount));
check("换到别的目录，旧页签不在了", await evalJs(`!document.querySelector('[data-work-dir$="/子"]')`));
await waitFor(`document.querySelector("#fileViewer").classList.contains("hidden")`, 8000).catch(() => {});
check("换到别的目录，预览也收了", await evalJs(`document.querySelector("#fileViewer").classList.contains("hidden")`));

// 换回来：按新的一段重新开始，不把上一段的旧页签带回来
await openConversation("甲一");
check("换回原目录，根回来", await follow(A));
check("换回原目录，页签从新的一段开始", (await evalJs(tabCount)) === 0, await evalJs(tabCount));

await close();
