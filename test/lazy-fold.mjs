// 撮要前文：冷开只留壳，按键与跳转同步补画，收起后不重挂交互网页。
import { connect, check, PAGE } from "./lib.mjs";

const { send, evalJs, waitFor, close } = await connect();
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
const day = "2026-11-01T00:00:00.000Z",
  paragraphs = Array.from({ length: 8 }, (_, i) => `前文第 ${i + 1} 段，供滚动与节点统计。`).join("\n\n"),
  longQuestion = "问句前半段，收起时只露四行。\n".repeat(12) + "旁注落在截断处之后",
  embed = '```html\n<!doctype html><button type="button">旧嵌件</button>\n```';
const fixture = (id, withEmbed = false) => {
  const msg = (suffix, role, content, extra = {}) => ({
    id: `${id}-${suffix}`,
    role,
    content,
    timestamp: day,
    ...(role === "assistant" && { status: "complete", modelName: "假模型" }),
    ...extra
  });
  const before = Array.from({ length: 24 }, (_, i) => [
    msg(`q${i}`, "user", i === 0 ? longQuestion : `旧问 ${i}`),
    msg(`a${i}`, "assistant", i === 0 && withEmbed ? `引文出处\n\n${embed}` : paragraphs)
  ]).flat();
  const divider = msg("summary", "context", "", { summary: "旧问旧答的撮要", compacted: before.length });
  const quote = msg("new-q", "user", "新问", { quote: { text: "引文出处", messageId: `${id}-a0` } });
  return {
    id,
    title: id,
    createdAt: day,
    updatedAt: day,
    profileId: "p1",
    messages: [...before, divider, quote, msg("new-a", "assistant", paragraphs.repeat(3))],
    forks: [
      {
        id: `${id}-fork`,
        parentId: quote.id,
        createdAt: day,
        messages: [msg("alt-a", "assistant", "后续答复的另一版本", { timestamp: "2026-11-01T00:00:01.000Z" })]
      }
    ],
    threads: [
      {
        id: `${id}-thread`,
        createdAt: day,
        updatedAt: day,
        anchor: { messageId: `${id}-q0`, text: "旁注落在截断处之后", part: 0 },
        messages: []
      }
    ]
  };
};
const seed = {
  version: 5,
  settings: {
    name: "测",
    theme: "light",
    inkMotion: "off",
    activeProfileId: "p1",
    lastView: "chat",
    lastConversationId: "keys",
    autoTitle: false
  },
  profiles: [{ id: "p1", source: "custom", name: "假模型", model: "fake", baseUrl: "http://127.0.0.1:8798/v1", apiKey: "k" }],
  conversations: [fixture("keys"), fixture("quotes", true), fixture("notes")],
  library: [],
  drafts: {}
};
await send("Page.navigate", { url: PAGE + "preview.html" });
await evalJs(`localStorage.setItem("yan-chat-v1", ${JSON.stringify(JSON.stringify(seed))}); true`);
await send("Page.navigate", { url: PAGE });
const toggle = `document.querySelector("#messages [data-toggle-compacted]:not(.hidden)")`,
  fold = `document.querySelectorAll("#messages > .compacted")`,
  node = id => `document.querySelector('#messages > [data-message="${id}"]')`,
  north = el => `(${el}.getBoundingClientRect().top - document.querySelector("#chatScroll").getBoundingClientRect().top)`;
const click = sel => evalJs(`${sel}.click(); true`);
const open = async id => {
  await click(`document.querySelector('[data-conversation="${id}"] .history-open')`);
  await waitFor(`!!${node(`${id}-summary`)}`);
};
const key = async (key, code, windowsVirtualKeyCode, text, modifiers = 0) => {
  const params = { key, code, windowsVirtualKeyCode, modifiers };
  await send("Input.dispatchKeyEvent", text ? { ...params, type: "keyDown", text } : { ...params, type: "rawKeyDown" });
  await send("Input.dispatchKeyEvent", { ...params, type: "keyUp" });
};
await waitFor(`!!${toggle} && !!${node("keys-new-a")}.querySelector(".markdown")`);
const folded = await evalJs(`[...${fold}].map(el => [el.dataset.message, el.childElementCount, getComputedStyle(el).display])`);
check(
  "first draw leaves 48 folded ID shells with no message bodies",
  folded.length === 48 && folded.every(([id, size, display]) => /^keys-[qa]\d+$/.test(id) && size === 0 && display === "none"),
  `${folded.length} shells, ${folded.reduce((sum, [, size]) => sum + size, 0)} direct children`
);
await evalJs(`(() => {
  window.keyShell = ${node("keys-a23")};
  const host = document.querySelector("#chatScroll"), divider = ${node("keys-summary")};
  host.scrollTop += ${north("divider")} - 180;
  divider.querySelector("summary").focus({ preventScroll: true });
  return true;
})()`);
await key("Tab", "Tab", 9);
check("Tab reaches the collapsed section's expand button", await evalJs(`document.activeElement === ${toggle}`));
const before = await evalJs(north(node("keys-summary")));
await key(" ", "Space", 32, " ");
// 补画出来的气泡由 ResizeObserver 在下一帧才量出「长了要折起」，折角一添、线上面的字又高两行；
// 托住分隔线的那一帧跟上来才叫落定（见 18-outline.js 展开处）。等它落定再验，不抢在中间判。
await waitFor(`!!${node("keys-q0")}.querySelector(".ub-fold")`);
await evalJs(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
check(
  "Space paints into the original shell and holds the divider at the same viewport offset",
  await evalJs(`!${fold}.length && window.keyShell === ${node("keys-a23")} && !!window.keyShell.querySelector(".markdown p") &&
    Math.abs(${north(node("keys-summary"))} - ${before}) < 3 && document.activeElement === ${toggle}`)
);
await key("Tab", "Tab", 9, "", 8);
await key("Tab", "Tab", 9, "", 8);
check("keyboard reaches a control in the revealed reply", await evalJs(`!!document.activeElement.closest('[data-message="keys-a23"]')`));

await open("quotes");
const quote = `${node("quotes-new-q")}.querySelector(".user-quote")`,
  app = `${node("quotes-a0")}.querySelector(".html-app")`;
check("a folded interactive reply has no iframe to mount", await evalJs(`!${app}`));
await evalJs(`window.quoteShell = ${node("quotes-a0")}; true`);
await click(quote);
await waitFor(`${app}?.dataset.appState === "ready"`);
// 跳过去落在哪一版上（同一个节点、已画出来、内嵌网页挂起来）是本篇要守的；落点在视口里没停住是另一件事
// （撮要前文展开后落点会被弹回底部，主干上一样，见另报），这里不拿位置作断言。
check(
  "quote jumps to its freshly drawn reply, not to the box of the invisible shell",
  await evalJs(`window.quoteShell === ${node("quotes-a0")} && window.quoteShell.classList.contains("flash") &&
    !!window.quoteShell.querySelector(".markdown p") && !!${app}.querySelector("iframe") && !${fold}.length`)
);
await evalJs(`window.oldFrame = ${app}.querySelector("iframe"); window.oldAppId = ${app}.dataset.appId; true`);
await click(toggle);
await click(`${node("quotes-new-a")}.querySelector('[data-action="branch-next"]')`);
await waitFor(`!!${node("quotes-alt-a")}`);
check(
  "switching the visible version leaves the folded front and its painted iframe intact",
  await evalJs(`${fold}.length === 48 && !${node("quotes-new-a")} && ${app}.querySelector("iframe") === window.oldFrame`)
);
await click(toggle);
check(
  "opening again keeps the original interactive mount",
  await evalJs(
    `${app}.querySelector("iframe") === window.oldFrame && ${app}.dataset.appId === window.oldAppId && ${app}.dataset.appState === "ready"`
  )
);

await open("notes");
await click('document.querySelector("#chatMeta [data-open-notes]")');
await click("document.querySelector('[data-side-open=\"notes-thread\"]')");
await evalJs(`window.noteShell = ${node("notes-q0")}; true`);
await click('document.querySelector("#sideAnchor")');
check(
  "side-note jump draws and opens the first folded bubble before landing on the marked text",
  await evalJs(`!${fold}.length && window.noteShell === ${node("notes-q0")} && window.noteShell.classList.contains("flash") &&
    window.noteShell.querySelector(".user-bubble.open mark.note-anchor.active")?.textContent === "旁注落在截断处之后" &&
    ${north("window.noteShell")} >= -2 && ${north("window.noteShell")} < 500`)
);
close();
