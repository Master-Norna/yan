// 工作区跟随待绑目录：欢迎页目录签、组的默认目录、组首「＋」在发出第一问前就该落到那个目录；
// 目录签落定后才跟，逐字输入的半截路径不跟；顶上的「翻页」仍是散列的一张、不粘目录。
import { mkdirSync, writeFileSync } from "node:fs";
import { connect, check, sleep, PAGE, ARCHIVE } from "./lib.mjs";
const { send, evalJs, waitFor, close } = await connect();

const A = `${ARCHIVE}/甲`,
  B = `${ARCHIVE}/乙`;
mkdirSync(`${A}/子`, { recursive: true });
mkdirSync(B, { recursive: true });
writeFileSync(`${A}/甲.md`, "# 甲\n");
writeFileSync(`${B}/乙.md`, "# 乙\n");
writeFileSync(`${ARCHIVE}/卷宗.md`, "# 卷宗\n");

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
    groups: [{ id: "g1", name: "一组", createdAt: at, presetId: "", workdir: A }]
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
  conversations: [conversation("甲一", A), conversation("乙一", B), conversation("组一", A, { groupId: "g1" })],
  library: [],
  drafts: {}
};

await send("Page.navigate", { url: `${PAGE}preview.html` });
await sleep(400);
await evalJs(`localStorage.setItem("yan-chat-v1", ${JSON.stringify(JSON.stringify(settings))}); true`);
await send("Page.navigate", { url: PAGE });
await waitFor(`typeof document.querySelector("#openLibrary")?.onclick === "function"`, 10000);
await waitFor(`!document.querySelector("#welcome").classList.contains("hidden")`, 8000);

const crumb = `document.querySelector("#workCrumbs .here")?.title`;
const seal = `document.querySelector("#welcome .seal")?.textContent`;
const chip = `document.querySelector("#workdirChip .chip-text")?.textContent`;
const follow = async path => {
  await waitFor(`${crumb} === ${JSON.stringify(path)}`, 8000).catch(() => {});
  return evalJs(`${crumb} === ${JSON.stringify(path)}`);
};

// 一、欢迎页已有待绑目录：一条还没发，工作区就该落在这个目录，不是卷宗
await evalJs(`document.querySelector("#stagePin").click(); document.querySelector("#stageWorkBtn").click(); true`);
await waitFor(`!document.querySelector("#stageWork").classList.contains("hidden")`);
check(
  "欢迎页待绑目录时，工作区先落在该目录",
  await follow(A),
  await evalJs(`${crumb} + " · " + document.querySelector("#workStrips").textContent.slice(0, 60)`)
);
await waitFor(`!!document.querySelector('[data-work-file$="/甲.md"]')`, 8000).catch(() => {});
check("工作区列出的是该目录里的件", await evalJs(`!!document.querySelector('[data-work-file$="/甲.md"]')`));
check("欢迎页仍称执事", (await evalJs(seal)) === "行" && (await evalJs(chip)) === "甲");

// 二、目录签落定后即时换根
await evalJs(`document.querySelector("#workdirChip").click(); true`);
await waitFor(`!!document.querySelector("#workdirInput")`);
await evalJs(
  `(() => { const input = document.querySelector("#workdirInput"); input.value = ${JSON.stringify(B)}; input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); return true; })()`
);
check("目录签落定后工作区跟着换到新目录", await follow(B), await evalJs(crumb));
await waitFor(`!!document.querySelector('[data-work-file$="/乙.md"]')`, 8000).catch(() => {});
check("换过去后列的是新目录的件", await evalJs(`!!document.querySelector('[data-work-file$="/乙.md"]')`));

// 二之二、收口不止回车一处：输入新目录后把焦点停在「选择…」上按 Esc，由全局关闭浮层收掉，
// 也要走到同一个落定（早先漏了这一路，工作区停在旧根直到下次同步）
await evalJs(`document.querySelector("#workdirChip").click(); true`);
await waitFor(`!!document.querySelector("#workdirInput")`);
await evalJs(
  `(() => { const input = document.querySelector("#workdirInput"); input.value = ${JSON.stringify(A)}; input.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("#workdirPick").focus(); return document.activeElement.id; })()`
);
await evalJs(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); true`);
await sleep(300);
check(
  "焦点在「选择…」上按 Esc 也算落定，工作区跟着换根",
  (await evalJs(crumb)) === A && !(await evalJs(`!!document.querySelector(".chip-pop")`)),
  await evalJs(`JSON.stringify({ crumb: ${crumb}, pop: !!document.querySelector(".chip-pop") })`)
);

// 三、点开一段绑了目录的对话：照常跟过去
await evalJs(`document.querySelector('[data-conversation="甲一"] .history-open').click(); true`);
check("点开绑定目录的对话，工作区跟过去", await follow(A));

// 四、在目录组首「＋」另起一张：还是这个目录，不能变回卷宗
await waitFor(`!!document.querySelector('[data-history-workdir=${JSON.stringify(A)}]')`, 8000);
await evalJs(`document.querySelector('[data-history-workdir=${JSON.stringify(A)}]').click(); true`);
await waitFor(`!document.querySelector("#welcome").classList.contains("hidden")`);
check("目录组首「＋」另起时，工作区仍在这个目录", await follow(A), await evalJs(crumb));
check("目录组首「＋」另起的这一问仍是行", (await evalJs(seal)) === "行");

// 五、组的默认目录同样算数（先清掉上一步的目录签，免得它的优先级把组的目录盖住）
await evalJs(`delete __yanState().settings.pendingWorkdir; true`);
await evalJs(`document.querySelector('[data-group-new="g1"]').click(); true`);
await waitFor(`!document.querySelector("#welcome").classList.contains("hidden")`);
check("从分组「＋」另起时，工作区跟组的默认目录", await follow(A), await evalJs(crumb));
check("分组的一问仍带着组的目录", (await evalJs(seal)) === "集" && (await evalJs(chip)) === "甲");

// 六、顶上的「翻页」仍是散列的一张，不粘目录
await evalJs(`document.querySelector("#newChat").click(); true`);
await waitFor(`!document.querySelector("#welcome").classList.contains("hidden")`);
check("翻页后工作区回到卷宗", await follow(ARCHIVE), await evalJs(`JSON.stringify({ crumb: ${crumb}, chip: ${chip} })`));
check("翻页后目录签也回到卷宗", (await evalJs(chip)) === "卷宗");

// 七、同一目录的另一种写法不算换根：首问准备后写给对话的是规范路径，./ 与末尾斜杠只是写法
await evalJs(`document.querySelector("#workdirChip").click(); true`);
await waitFor(`!!document.querySelector("#workdirInput")`);
await evalJs(
  `(() => { const input = document.querySelector("#workdirInput"); input.value = ${JSON.stringify(`${A}/./`)}; input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); return true; })()`
);
check("带 ./ 的写法照常落到同一个目录", await follow(A), await evalJs(crumb));
await waitFor(`!!document.querySelector('[data-work-dir$="/子"]')`, 8000);
await evalJs(`document.querySelector('[data-work-dir$="/子"]').click(); true`);
await waitFor(`!!document.querySelector('[data-work-dir$="/子"][aria-expanded="true"]')`, 8000);
await waitFor(`!!document.querySelector('[data-work-file$="/甲.md"]')`, 8000);
await evalJs(
  `document.querySelector('[data-work-file$="/甲.md"]').dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })); true`
);
await waitFor(`!!document.querySelector("#workTabs .work-tab")`);
const keptTabs = `document.querySelectorAll("#workTabs .work-tab").length`;
const beforeTabs = await evalJs(keptTabs);
// 切到同一目录的那段对话（workdir 是规范路径）：同一个目录，页签与展开都不该清
await evalJs(`document.querySelector('[data-conversation="甲一"] .history-open').click(); true`);
await follow(A);
check(
  "同一目录的另一种写法落到对话时不换根，页签与展开都留着",
  (await evalJs(keptTabs)) === beforeTabs && (await evalJs(`!!document.querySelector('[data-work-dir$="/子"][aria-expanded="true"]')`)),
  await evalJs(`JSON.stringify({ tabs: ${keptTabs}, expanded: !!document.querySelector('[data-work-dir$="/子"][aria-expanded="true"]') })`)
);

check(
  "切来切去后工作区内容区仍在",
  await evalJs(
    `document.querySelector("#workContent").clientWidth > 0 && !document.querySelector("#stageWork").classList.contains("hidden")`
  )
);

await close();
