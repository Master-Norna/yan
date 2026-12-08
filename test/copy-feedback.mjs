// 复制失败要照实说：剪贴板两条路都落空时，不能照旧报「已复制」——人正照着这句话把手里那份丢了。
// 各入口（消息、代码块、旁注）走同一个 copyAndSay，失败提示只有一处。
import { connect, check, sleep, PAGE } from "./lib.mjs";
const { send, evalJs, waitFor, close } = await connect();
const T = "2026-12-08T08:00:00.000Z";
const conversation = {
  id: "copy-probe",
  title: "复制探针",
  createdAt: T,
  updatedAt: T,
  forks: [],
  threads: [
    {
      id: "t1",
      anchor: { messageId: "a1", text: "", occurrence: 0 },
      createdAt: T,
      updatedAt: T,
      messages: [{ id: "n1", role: "assistant", content: "旁注里的一条答", timestamp: T, status: "complete" }]
    }
  ],
  messages: [
    { id: "u1", role: "user", content: "复制探针", timestamp: T, status: "complete" },
    { id: "a1", role: "assistant", content: '正文一段。\n\n```js\nconsole.log("hi");\n```', timestamp: T, status: "complete" }
  ]
};
await send("Page.navigate", { url: PAGE + "preview.html" });
await sleep(600);
await evalJs(
  `localStorage.setItem("yan-chat-v1", JSON.stringify({ version: 6, settings: { name: "测", theme: "light", inkMotion: "off", mode: "chat", activeProfileId: "p1", autoTitle: false }, profiles: [{ id: "p1", source: "custom", name: "假模型", model: "fake", baseUrl: "http://127.0.0.1:8798/v1", apiKey: "k", maxTokens: 8192, quota: "100k", usedTokens: 0, systemPrompt: "" }], conversations: [${JSON.stringify(conversation)}], library: [], drafts: {} })); true`
);
await send("Page.navigate", { url: PAGE });
await sleep(1200);
await waitFor(`!!document.querySelector('[data-conversation="copy-probe"] .history-open')`);
await evalJs(`document.querySelector('[data-conversation="copy-probe"] .history-open').click(); true`);
await waitFor(
  `!!document.querySelector("#messages .message.assistant [data-action='copy']") && !!document.querySelector("#messages .code-block [data-copy-code]")`
);
const clearToast = () => evalJs(`document.querySelector("#toast").textContent = ""; true`);
const copyAction = selector => evalJs(`document.querySelector(${JSON.stringify(selector)}).click(); true`);

// 成功：报「已复制」，内容真进了剪贴板
await evalJs(
  `(() => { window.__copied = null; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async text => { window.__copied = text; } } }); return true; })()`
);
await clearToast();
await copyAction("#messages .message.assistant [data-action='copy']");
await waitFor(`document.querySelector("#toast").textContent === "已复制"`);
check(
  "复制答复成功照说已复制，内容进了剪贴板",
  await evalJs(`window.__copied?.includes("正文一段")`),
  await evalJs(`JSON.stringify(window.__copied)`)
);

// 两条路都落空：消息复制报失败，不报已复制
await evalJs(
  `(() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("denied"); } } }); window.__execCopy = document.execCommand; document.execCommand = () => false; return true; })()`
);
await clearToast();
await copyAction("#messages .message.assistant [data-action='copy']");
await waitFor(`document.querySelector("#toast").textContent === "复制失败，请手动选中后再复制"`);
check("复制失败照实说，不说已复制", await evalJs(`document.querySelector("#toast").textContent !== "已复制"`));

// 代码块的小画钮：同样报失败，画钮不换成「已复制」
await clearToast();
await copyAction("#messages .code-block [data-copy-code]");
await waitFor(`document.querySelector("#toast").textContent === "复制失败，请手动选中后再复制"`);
check(
  "代码块复制失败也照实说",
  await evalJs(`!document.querySelector("#messages .code-block [data-copy-code]").textContent.includes("已复制")`)
);

// 旁注里的复制：同一个入口，同样报失败
await evalJs(`document.querySelector("#messages .message.assistant .note-mark").click(); true`);
await waitFor(
  `!document.querySelector("#sidePanel").classList.contains("hidden") && !!document.querySelector("#sideMessages [data-action='copy']")`
);
await clearToast();
await copyAction("#sideMessages [data-action='copy']");
await waitFor(`document.querySelector("#toast").textContent === "复制失败，请手动选中后再复制"`);
check("旁注复制失败也照实说", await evalJs(`document.querySelector("#toast").textContent !== "已复制"`));

await evalJs(`delete navigator.clipboard; document.execCommand = window.__execCopy; delete window.__execCopy; true`);
await close();
