// 新起的这一问落在哪个目录、归不归组：从组首「＋」起，组的默认目录说了算，不带上别处留下的待绑目录；
// 从目录组首「＋」起，就只是这个目录的一张，不归进上一处待归的组。
import { mkdirSync, writeFileSync } from "node:fs";
import { connect, check, sleep, PAGE, ARCHIVE } from "./lib.mjs";
const { send, evalJs, waitFor, close } = await connect();

const A = `${ARCHIVE}/甲`,
  B = `${ARCHIVE}/乙`;
mkdirSync(A, { recursive: true });
mkdirSync(B, { recursive: true });
writeFileSync(`${A}/甲.md`, "# 甲\n");
writeFileSync(`${B}/乙.md`, "# 乙\n");

const at = "2026-12-05T00:00:00.000Z";
const conversation = (id, workdir, extra = {}) => ({
  id,
  title: id,
  createdAt: at,
  updatedAt: at,
  workdir,
  forks: [],
  threads: [],
  messages: [{ id: `${id}-u`, role: "user", content: "……", timestamp: at }],
  ...extra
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
    pendingWorkdir: A,
    groups: [{ id: "g1", name: "一组", createdAt: at, presetId: "", workdir: B }]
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
  conversations: [conversation("甲一", A), conversation("乙一", B), conversation("组一", B, { groupId: "g1" })],
  library: [],
  drafts: {}
};

await send("Page.navigate", { url: `${PAGE}preview.html` });
await sleep(400);
await evalJs(`localStorage.setItem("yan-chat-v1", ${JSON.stringify(JSON.stringify(settings))}); true`);
await send("Page.navigate", { url: PAGE });
await waitFor(`typeof document.querySelector("#openLibrary")?.onclick === "function"`, 10000);
await waitFor(`!document.querySelector("#welcome").classList.contains("hidden")`, 8000);

const seal = `document.querySelector("#welcome .seal")?.textContent`;
const chip = `document.querySelector("#workdirChip .chip-text")?.textContent`;
const pending = `JSON.stringify({ workdir: __yanState().settings.pendingWorkdir || "", group: __yanState().settings.pendingGroupId || "" })`;

// 先有一处待绑的目录（甲），再从组首「＋」起：组的默认目录（乙）说了算，不能还粘着甲
await evalJs(`document.querySelector('[data-group-new="g1"]').click(); true`);
await waitFor(`!document.querySelector("#welcome").classList.contains("hidden")`);
check("从组里新起：待绑目录让位给组的默认目录", JSON.parse(await evalJs(pending)).workdir === "", await evalJs(pending));
check("从组里新起：目录签写组的默认目录", (await evalJs(chip)) === "乙", await evalJs(chip));
check("从组里新起：这一问归组、称集", (await evalJs(seal)) === "集", await evalJs(seal));

// 再从目录组首「＋」起：就只是这个目录的一张，不归进上一处待归的组
await evalJs(`document.querySelector('[data-history-workdir=${JSON.stringify(A)}]').click(); true`);
await waitFor(`!document.querySelector("#welcome").classList.contains("hidden")`);
check("从目录组新起：待归组让位", JSON.parse(await evalJs(pending)).group === "", await evalJs(pending));
check("从目录组新起：目录签写这个目录", (await evalJs(chip)) === "甲", await evalJs(chip));
check("从目录组新起：这一问不归组、称行", (await evalJs(seal)) === "行", await evalJs(seal));

// 反向再来一遍：目录组之后从组首「＋」起，仍以组的默认目录为准
await evalJs(`document.querySelector('[data-group-new="g1"]').click(); true`);
await waitFor(`!document.querySelector("#welcome").classList.contains("hidden")`);
check(
  "来回换入口后，从组里新起仍以组的默认目录为准",
  (await evalJs(chip)) === "乙" && JSON.parse(await evalJs(pending)).workdir === "",
  await evalJs(pending)
);

await close();
