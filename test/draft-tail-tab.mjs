// 续稿只认写下它的那个页签（#628）：复制标签页把 sessionStorage 连同身份一并带过来时要换号，两页同号会互相盖掉续稿；
// 同一标签页刷新仍沿用原来的号，自己的续稿还在眼前；#626 留下的无页签旧续稿不自动填框，按需「取回旧续稿」搬成本页续稿.
// 号靠一把随页面结束自动放开的 Web Lock 占住：崩溃（没有 pagehide）后重开仍沿用原号；本页已有自己的续稿时旧续稿不再露头、取不回
import { connect, check, sleep, PAGE, DEBUG, WORK } from "./lib.mjs";
const BASE = PAGE.replace(/\/$/, "");
const post = (path, body) =>
  fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.json());
const now = new Date().toISOString();
const conversation = {
  id: "tail-1",
  title: "续稿",
  createdAt: now,
  updatedAt: now,
  profileId: "p1",
  forks: [],
  threads: [],
  messages: [
    { id: "tail-1-u", role: "user", content: "问一句", timestamp: now },
    { id: "tail-1-a", role: "assistant", content: "答一句", status: "complete", timestamp: now, modelName: "假模型" }
  ]
};
await post("/api/chats/save", { root: "", savedAt: Date.now(), conversation });
const seed = `localStorage.setItem("yan-chat-v1", JSON.stringify({ version: 5, settings: { name: "测", theme: "light", inkMotion: "off", activeProfileId: "p1", autoTitle: false }, profiles: [{ id: "p1", source: "custom", name: "假模型", model: "fake", baseUrl: "http://127.0.0.1:8798/v1", apiKey: "k", temperature: .7, quota: "", usedTokens: 0, systemPrompt: "" }], conversations: [], library: [], drafts: {} })); true`;
// 自己连一个页面 target（另开的标签页，不共用 connect 的那一页）
async function openTarget(url) {
  const target = await (await fetch(DEBUG + "/json/new?" + encodeURIComponent(url), { method: "PUT" })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(r => (ws.onopen = r));
  let seq = 0;
  const pending = new Map();
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.reject(Error(m.error.message)) : p.resolve(m.result);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evalJs = async expression => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || "eval failed");
    return r.result.value;
  };
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Emulation.setDeviceMetricsOverride", { width: 1380, height: 900, deviceScaleFactor: 1, mobile: false });
  return { id: target.id, send, evalJs, close: () => ws.close() };
}
const booted = e => e(`typeof document.querySelector("#openLibrary")?.onclick === "function"`).catch(() => false);
async function until(fn, timeout = 20000) {
  for (const t = Date.now(); Date.now() - t < timeout; await sleep(120)) {
    const v = await fn().catch(() => false);
    if (v) return v;
  }
  throw Error("timeout");
}
// /json/new 带网址新开的页可能先落在 about:blank：只看 readyState 会在空白页上就通过，紧接着读 sessionStorage 报 SecurityError。
// 等它确已落在 preview.html 上（同源、可写存储）再动它。
const previewReady = t =>
  until(() => t.evalJs(`location.href === ${JSON.stringify(PAGE + "preview.html")} && document.readyState === "complete"`));
const { send, evalJs, waitFor, close } = await connect();
await send("Page.navigate", { url: PAGE + "preview.html" });
await sleep(500);
await evalJs(seed);
await send("Page.navigate", { url: PAGE });
await waitFor(`!!document.querySelector('[data-conversation="tail-1"]')`, 8000);
await evalJs(`document.querySelector('[data-conversation="tail-1"] .history-open').click(); true`);
await waitFor(`!!document.querySelector("#chatInput") && !document.querySelector("#composerArea").classList.contains("hidden")`, 8000);
// 这一页写一份共享草稿
await evalJs(`(i => { i.value = "共享稿"; i.dispatchEvent(new Event("input")); })(document.querySelector("#chatInput")); true`);
const tabA = await evalJs(`sessionStorage.getItem("yan-tab")`);
check("the page keeps its tab number in sessionStorage", !!tabA);
// 给这一页安一份自己的续稿（认这个页签的号），存盘后刷新
await evalJs(
  `(() => { __yanState().drafts["tail:" + ${JSON.stringify(tabA)} + ":tail-1"] = { text: "A 的续稿", attachments: [], quote: null, updatedAt: Date.now() }; __yanSave(); return true; })()`
);
const reopen = async (e, w) => {
  // 刚发过 reload：等新文档把事件绑好（旧文档在换页那一下还答得出话），再点开对话
  await until(() => e(`typeof document.querySelector("#openLibrary")?.onclick === "function"`), 15000);
  await w(`!!document.querySelector('[data-conversation="tail-1"]')`, 8000);
  await e(`document.querySelector('[data-conversation="tail-1"] .history-open').click(); true`);
  await until(() => e(`!document.querySelector("#composerArea").classList.contains("hidden")`), 8000);
  await sleep(300);
};
await send("Page.reload");
await waitFor(`!!document.querySelector('[data-conversation="tail-1"]')`, 8000);
await reopen(evalJs, waitFor);
check(
  "a same-tab reload keeps the same tab number and shows its own tail",
  (await evalJs(`sessionStorage.getItem("yan-tab")`)) === tabA &&
    (await evalJs(`document.querySelector("#chatInput").value`)) === "A 的续稿"
);
// 复制标签页：同一份 yan-tab 被带到新页，localStorage 同源共享，原页还活着
const b = await openTarget(PAGE + "preview.html");
await previewReady(b);
await b.evalJs(`sessionStorage.setItem("yan-tab", ${JSON.stringify(tabA)}); true`);
await b.send("Page.navigate", { url: PAGE });
await until(() => booted(b.evalJs));
const tabB = await b.evalJs(`sessionStorage.getItem("yan-tab")`);
check("a copied page inheriting the same sessionStorage number gets a new one", !!tabB && tabB !== tabA, `${tabA} → ${tabB}`);
await reopen(b.evalJs, async (expr, ms) => until(() => b.evalJs(expr), ms));
check(
  "the copied page sees the shared draft, not the other tab's tail",
  (await b.evalJs(`document.querySelector("#chatInput").value`)) === "共享稿"
);
await b.evalJs(`(i => { i.value += "，新页添一句"; i.dispatchEvent(new Event("input")); })(document.querySelector("#chatInput")); true`);
await sleep(500);
const afterB = await b.evalJs(
  `({ shared: __yanState().drafts["tail-1"]?.text, tail: __yanState().drafts["tail:" + ${JSON.stringify(tabA)} + ":tail-1"]?.text })`
);
check(
  "typing in the copied page writes the shared draft and leaves the other tab's tail alone",
  afterB.shared === "共享稿，新页添一句" && afterB.tail === "A 的续稿",
  JSON.stringify(afterB)
);
// #626 的无页签旧续稿：不自动填框，按需出现「取回旧续稿」，点了搬成本页的续稿
await b.evalJs(
  `(() => { __yanState().drafts["tail:tail-1"] = { text: "旧日的续稿", attachments: [], quote: { text: "旧引文", messageId: "" }, updatedAt: Date.now() }; __yanSave(); return true; })()`
);
await b.send("Page.reload");
await reopen(b.evalJs, async (expr, ms) => until(() => b.evalJs(expr), ms));
const takeVisible = `[...document.querySelectorAll("#composerArea [data-take-old-tail]")].some(el => !el.classList.contains("hidden"))`;
check(
  "the old untagged tail is not put into the box, and a restore entry appears",
  (await b.evalJs(`document.querySelector("#chatInput").value`)) === "共享稿，新页添一句" && (await b.evalJs(takeVisible)) === true
);
await b.evalJs(`document.querySelector("#composerArea [data-take-old-tail]").click(); true`);
await sleep(500);
const afterTake = await b.evalJs(
  `({ value: document.querySelector("#chatInput").value, quote: document.querySelector("#composerQuote").classList.contains("hidden") ? "" : document.querySelector("#composerQuote .composer-quote-text").textContent, old: __yanState().drafts["tail:tail-1"] === undefined, own: __yanState().drafts["tail:" + ${JSON.stringify(tabB)} + ":tail-1"]?.text, shared: __yanState().drafts["tail-1"]?.text, entry: ${takeVisible} })`
);
check(
  "taking it moves the old tail to this tab's own slot, with its quote, leaving the shared draft be",
  afterTake.value === "旧日的续稿" &&
    afterTake.quote === "旧引文" &&
    afterTake.old &&
    afterTake.own === "旧日的续稿" &&
    afterTake.shared === "共享稿，新页添一句" &&
    afterTake.entry === false,
  JSON.stringify(afterTake)
);
await b.evalJs(`__yanSave(); true`);
await b.send("Page.reload");
await reopen(b.evalJs, async (expr, ms) => until(() => b.evalJs(expr), ms));
const afterReload = await b.evalJs(`({ value: document.querySelector("#chatInput").value, entry: ${takeVisible} })`);
check(
  "the taken tail is still there after a reload, and the restore entry is gone",
  afterReload.value === "旧日的续稿" && afterReload.entry === false,
  JSON.stringify(afterReload)
);
// 本页已有自己的续稿（上面取回的那份）时，#626 的旧续稿不该再露头，更不许点一下把新稿盖掉
await b.evalJs(
  `(() => { __yanState().drafts["tail:tail-1"] = { text: "另一份旧续稿", attachments: [], quote: null, updatedAt: Date.now() }; __yanSave(); return true; })()`
);
await b.send("Page.reload");
await reopen(b.evalJs, async (expr, ms) => until(() => b.evalJs(expr), ms));
const guarded = await b.evalJs(
  `(() => { const before = document.querySelector("#chatInput").value, entry = ${takeVisible}; document.querySelector("#composerArea [data-take-old-tail]").click(); return { before, entry, after: document.querySelector("#chatInput").value, own: __yanState().drafts["tail:" + ${JSON.stringify(tabB)} + ":tail-1"]?.text, old: __yanState().drafts["tail:tail-1"]?.text, entryAfter: ${takeVisible} }; })()`
);
check(
  "with a tail of its own this tab hides the old-tail entry and never lets the old draft overwrite the newer one",
  guarded.before === "旧日的续稿" &&
    guarded.entry === false &&
    guarded.after === "旧日的续稿" &&
    guarded.own === "旧日的续稿" &&
    guarded.old === "另一份旧续稿" &&
    guarded.entryAfter === false,
  JSON.stringify(guarded)
);
// 异常退出（崩溃，没有离页事件）：锁由浏览器随页面结束自动放开，重开同一号时仍沿用原来的号、续稿还在眼前
const crasher = "crash-tab";
await b.evalJs(
  `(() => { __yanState().drafts["tail:" + ${JSON.stringify(crasher)} + ":tail-1"] = { text: "崩溃前的续稿", attachments: [], quote: null, updatedAt: Date.now() }; __yanSave(); return true; })()`
);
const c = await openTarget(PAGE + "preview.html");
await previewReady(c);
await c.evalJs(`sessionStorage.setItem("yan-tab", ${JSON.stringify(crasher)}); true`);
await c.send("Page.navigate", { url: PAGE });
await until(() => booted(c.evalJs));
await reopen(c.evalJs, async (expr, ms) => until(() => c.evalJs(expr), ms));
check("a tab with its own tail shows that tail", (await c.evalJs(`document.querySelector("#chatInput").value`)) === "崩溃前的续稿");
// 崩掉这一页：不派 pagehide、不做任何清理；试探到浏览器把它的锁放开（实测一两秒）再重开
void c.send("Page.crash").catch(() => {});
await until(
  () =>
    b.evalJs(`navigator.locks.query().then(q => !q.held.some(l => l.name === "yan-tab:" + ${JSON.stringify(crasher)}))`).catch(() => false),
  30000
);
const d = await openTarget(PAGE + "preview.html");
await previewReady(d);
await d.evalJs(`sessionStorage.setItem("yan-tab", ${JSON.stringify(crasher)}); true`);
await d.send("Page.navigate", { url: PAGE });
await until(() => booted(d.evalJs));
await reopen(d.evalJs, async (expr, ms) => until(() => d.evalJs(expr), ms));
const revived = await d.evalJs(`({ tab: sessionStorage.getItem("yan-tab"), value: document.querySelector("#chatInput").value })`);
check(
  "after an abnormal exit the reopened page keeps its tab number and its own tail is still in front of it",
  revived.tab === crasher && revived.value === "崩溃前的续稿",
  JSON.stringify(revived)
);
// 另开的几页用完就关：/json 里新建的 page 排在最前，connect() 取的是第一个 page——不关的话后面的用例会接到这一页上，
// 它还占着这个来源的浏览器存储（IndexedDB 连接开着，用例之间的 Storage.clearDataForOrigin 清不干净）
for (const target of [b, c, d]) {
  await fetch(`${DEBUG}/json/close/${target.id}`).catch(() => {});
  target.close();
}
for (let i = 0; i < 30; i++) {
  const targets = await (await fetch(DEBUG + "/json")).json().catch(() => []);
  if (!targets.some(t => [b.id, c.id, d.id].includes(t.id))) break;
  await sleep(100);
}
// 备寄期间不许取回旧续稿：点发送后、桥接还在准备时若点了它，寄出会按点发送那一刻的稿相减，
// 以刚发出文字开头的旧稿会被剪掉那段开头，磁盘和刷新后都只剩后半截
await post("/api/chats/save", {
  root: "",
  savedAt: Date.now(),
  conversation: {
    id: "tail-send",
    title: "备寄取回",
    createdAt: now,
    updatedAt: now,
    profileId: "p1",
    workdir: WORK,
    forks: [],
    threads: [],
    messages: [
      { id: "tail-send-u", role: "user", content: "问一句", timestamp: now },
      { id: "tail-send-a", role: "assistant", content: "答一句", status: "complete", timestamp: now, modelName: "假模型" }
    ]
  }
});
await send("Page.navigate", { url: PAGE + "preview.html" });
await sleep(500);
await evalJs(
  `localStorage.setItem("yan-chat-v1", JSON.stringify({ version: 5, settings: { name: "测", theme: "light", inkMotion: "off", activeProfileId: "p1", autoTitle: false }, profiles: [{ id: "p1", source: "custom", name: "假模型", model: "fake", baseUrl: "http://127.0.0.1:8798/v1", apiKey: "k", temperature: .7, quota: "", usedTokens: 0, systemPrompt: "" }], conversations: [], library: [], drafts: { "tail-send": { text: "abc", attachments: [], quote: null, updatedAt: 10 }, "tail:tail-send": { text: "abc 旧稿的后半", attachments: [], quote: { text: "旧引文", messageId: "" }, updatedAt: 11 } } })); true`
);
await send("Page.navigate", { url: PAGE });
await waitFor(`!!document.querySelector('[data-conversation="tail-send"]')`, 8000);
await evalJs(`document.querySelector('[data-conversation="tail-send"] .history-open').click(); true`);
await waitFor(
  `!!document.querySelector("#chatInput") && !document.querySelector("#composerArea").classList.contains("hidden") && document.querySelector("#chatInput").value === "abc"`,
  8000
);
const oldTake = await evalJs(
  `(() => { const el = document.querySelector("#composerArea [data-take-old-tail]"); return { visible: !el.classList.contains("hidden"), disabled: el.disabled }; })()`
);
check("before sending, the old-tail entry is visible and enabled", oldTake.visible && oldTake.disabled === false, JSON.stringify(oldTake));
await evalJs(`(() => {
  const original = window.fetch.bind(window);
  let release;
  const gate = new Promise(resolve => (release = resolve));
  window.__tailSend = { calls: 0, release, original };
  window.fetch = (...args) => {
    const prepare = String(args[0]).includes("/api/work/prepare") || String(args[1]?.body || "").includes('"path":"/api/work/prepare"');
    if (prepare && ++window.__tailSend.calls === 1) return gate.then(() => original(...args));
    return original(...args);
  };
  document.querySelector("#chatInput").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  return true;
})()`);
await waitFor(`window.__tailSend.calls === 1`, 8000);
const preparing = await evalJs(`(() => {
  const take = document.querySelector("#composerArea [data-take-old-tail]");
  take.click();
  return { visible: !take.classList.contains("hidden"), disabled: take.disabled, sendDisabled: document.querySelector("#chatSend").disabled, value: document.querySelector("#chatInput").value, old: __yanState().drafts["tail:tail-send"]?.text, own: __yanState().drafts["tail:" + sessionStorage.getItem("yan-tab") + ":tail-send"] };
})()`);
check(
  "while the send is being prepared, the restore entry is disabled and taking it does nothing",
  preparing.visible &&
    preparing.disabled &&
    preparing.sendDisabled &&
    preparing.value === "abc" &&
    preparing.old === "abc 旧稿的后半" &&
    preparing.own === undefined,
  JSON.stringify(preparing)
);
await evalJs(`window.__tailSend.release(); true`);
await waitFor(`__yanState().conversations.find(c => c.id === "tail-send")?.messages.length >= 4`, 15000);
await evalJs(`window.fetch = window.__tailSend.original; true`);
const sentState = await evalJs(`(() => {
  const c = __yanState().conversations.find(c => c.id === "tail-send");
  const take = document.querySelector("#composerArea [data-take-old-tail]");
  return { role: c.messages[2]?.role, sent: c.messages[2]?.content, value: document.querySelector("#chatInput").value, visible: !take.classList.contains("hidden"), disabled: take.disabled, old: __yanState().drafts["tail:tail-send"]?.text };
})()`);
check(
  "after the send the old draft is whole and the restore entry is enabled again",
  sentState.role === "user" &&
    sentState.sent === "abc" &&
    sentState.value === "" &&
    sentState.visible &&
    sentState.disabled === false &&
    sentState.old === "abc 旧稿的后半",
  JSON.stringify(sentState)
);
const takenAfter = await evalJs(`(() => {
  document.querySelector("#composerArea [data-take-old-tail]").click();
  return { value: document.querySelector("#chatInput").value, old: __yanState().drafts["tail:tail-send"] === undefined, own: __yanState().drafts["tail:" + sessionStorage.getItem("yan-tab") + ":tail-send"]?.text };
})()`);
check(
  "taking the old draft after the send restores all of it, prefix included",
  takenAfter.value === "abc 旧稿的后半" && takenAfter.old && takenAfter.own === "abc 旧稿的后半",
  JSON.stringify(takenAfter)
);
await evalJs(`__yanSave(); true`);
await sleep(300);
await send("Page.reload");
await waitFor(`!!document.querySelector('[data-conversation="tail-send"]')`, 8000);
await evalJs(`document.querySelector('[data-conversation="tail-send"] .history-open').click(); true`);
await until(() => evalJs(`!document.querySelector("#composerArea").classList.contains("hidden")`), 8000);
await sleep(300);
const reloadedSend = await evalJs(`({ value: document.querySelector("#chatInput").value, entry: ${takeVisible} })`);
check(
  "after a reload the restored old draft still has its whole text",
  reloadedSend.value === "abc 旧稿的后半" && reloadedSend.entry === false,
  JSON.stringify(reloadedSend)
);
await close();
process.exit(0);
