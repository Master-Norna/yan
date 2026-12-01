// 手点收起 / 展开一块内容时，视口里正看着的内容不该被挪走：收起一块在视口上方的高块（行迹、思绪），
// 下方内容会整体上移一段，看着像自己往上滚了；贴底跟随会再拽一次、越界的位置还会被夹回，两种力叠着更怪。
// 修法见 03-ui-utils.js 的 holdFoldView：块整块在滚动容器顶端之上时，scrollTop 跟着块的底边走。
import { connect, check, sleep, PAGE } from "./lib.mjs";
const { send, evalJs, waitFor, close } = await connect();
// 头四组要的是有动效那条路：显式钉住，别让机器设置决定跑哪条（无头浏览器默认减少动效）
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
const filler = Array.from({ length: 5 }, (_, i) => `第 ${i + 1} 段：这是一段较长的回答，用来把对话撑高。`).join("\n\n");
const names = ["read_file", "run_command", "list_files", "search_files", "write_file", "edit_file", "http_request", "read_document"];
const step = (m, i) => ({
  id: `s${m}-${i}`,
  name: names[i % names.length],
  arguments: JSON.stringify({ path: `src/f${i}.js`, command: "ls" }),
  status: "done",
  at: 1,
  title: `src/f${i}.js`,
  result: "320 行",
  display: `src/f${i}.js`,
  text: "320 行"
});
const messages = [];
for (let m = 0; m < 5; m++) {
  messages.push({ id: `u${m}`, role: "user", content: `问题 ${m}`, timestamp: "2026-10-07" });
  messages.push({
    id: `a${m}`,
    role: "assistant",
    content: filler,
    status: "complete",
    timestamp: "2026-10-07",
    steps: Array.from({ length: 24 }, (_, i) => step(m, i))
  });
}
const conv = { id: "fold", title: "收起", createdAt: "2026-10-07", updatedAt: new Date().toISOString(), forks: [], threads: [], messages };
await send("Page.navigate", { url: PAGE + "preview.html" });
await sleep(600);
await evalJs(
  `localStorage.setItem("yan-chat-v1", JSON.stringify({ version: 4, settings: { name: "测", theme: "light", inkMotion: "on", mode: "chat", activeProfileId: "p1", autoTitle: false }, profiles: [{ id: "p1", source: "custom", name: "假模型", model: "fake", baseUrl: "http://127.0.0.1:8798/v1", apiKey: "k", temperature: .7, maxTokens: 8192, quota: "100k", usedTokens: 0, systemPrompt: "" }], conversations: [${JSON.stringify(conv)}], library: [], drafts: {} })); true`
);
await send("Page.navigate", { url: PAGE });
await waitFor(`!!document.querySelector('[data-conversation="fold"]')`, 10000);
await evalJs(`document.querySelector('[data-conversation="fold"] .history-open').click(); true`);
await sleep(900);
const host = `document.querySelector("#chatScroll")`;
// 块下方最近的那一整条消息（它在这个块之后，块收短、视线托住时它相对视口不该动）
const mark = `(() => {
  const h = ${host}, frame = h.getBoundingClientRect(), d = document.querySelector('details[data-probe="1"]');
  const from = Math.max(d.getBoundingClientRect().bottom, frame.top);
  const el = [...document.querySelectorAll('#messages > .message')].find(m => m.getBoundingClientRect().top > from + 10);
  if (!el) return { ok: false };
  el.dataset.probeAnchor = "1";
  return { ok: true, top: Math.round(el.getBoundingClientRect().top - frame.top), scrollTop: Math.round(h.scrollTop), gap: Math.round(h.scrollHeight - h.scrollTop - h.clientHeight) };
})()`;
const after = `(() => {
  const h = ${host}, frame = h.getBoundingClientRect();
  const el = document.querySelector('[data-probe-anchor="1"]');
  if (!el) return { ok: false };
  const top = Math.round(el.getBoundingClientRect().top - frame.top);
  delete el.dataset.probeAnchor;
  return { ok: true, top, scrollTop: Math.round(h.scrollTop), gap: Math.round(h.scrollHeight - h.scrollTop - h.clientHeight) };
})()`;
// 展开第 3 答的行迹，得到一块很高的内容
await evalJs(
  `(() => { const d = [...document.querySelectorAll('#messages details.tool-stack')][2]; d.dataset.probe = "1"; d.querySelector(':scope > summary').click(); return true; })()`
);
await sleep(900);
const opened = await evalJs(
  `(() => { const d = document.querySelector('details[data-probe="1"]'); return { h: Math.round(d.getBoundingClientRect().height), open: d.open }; })()`
);
check("高块展开后真的很高（夹具成立）", opened.open && opened.h > 300, JSON.stringify(opened));

// 一、块整块在视口上方时收起：块下方那条消息不动，scrollTop 跟着块底走
await evalJs(
  `(() => { const d = document.querySelector('details[data-probe="1"]'); const h = ${host}; h.scrollTop += d.getBoundingClientRect().bottom - h.getBoundingClientRect().top + 200; return true; })()`
);
await sleep(600);
const a = await evalJs(mark);
await evalJs(`document.querySelector('details[data-probe="1"] > summary').click(); true`);
await sleep(1200);
const aNow = await evalJs(after);
check(
  "收起一块在视口上方的高块，视线里正看着的内容不动",
  a.ok && aNow.ok && Math.abs(aNow.top - a.top) <= 4,
  `before top=${a.top} after=${aNow.top}`
);
check(
  "收起时 scrollTop 跟着块底上移（不是把内容甩上去）",
  aNow.ok && aNow.scrollTop < a.scrollTop - 100,
  `before ${a.scrollTop} after ${aNow.scrollTop}`
);

// 二、块整个在视口里时收起：块顶本来就不动，顺带守住不误托
await evalJs(`(() => { const d = document.querySelector('details[data-probe="1"]'); d.open = true; return true; })()`);
await sleep(600);
await evalJs(
  `(() => { const d = document.querySelector('details[data-probe="1"]'); const h = ${host}; h.scrollTop += d.getBoundingClientRect().top - h.getBoundingClientRect().top - 60; return true; })()`
);
await sleep(600);
const b = await evalJs(
  `(() => { const h = ${host}, frame = h.getBoundingClientRect(), d = document.querySelector('details[data-probe="1"]'); return { top: Math.round(d.getBoundingClientRect().top - frame.top), scrollTop: Math.round(h.scrollTop) }; })()`
);
await evalJs(`document.querySelector('details[data-probe="1"] > summary').click(); true`);
await sleep(1200);
const bNow = await evalJs(
  `(() => { const h = ${host}, frame = h.getBoundingClientRect(), d = document.querySelector('details[data-probe="1"]'); return { top: Math.round(d.getBoundingClientRect().top - frame.top), scrollTop: Math.round(h.scrollTop) }; })()`
);
check("块在视口里时收起，块顶不动", Math.abs(bNow.top - b.top) <= 4, `before top=${b.top} after=${bNow.top}`);
check("块在视口里时收起，scrollTop 保持原位", Math.abs(bNow.scrollTop - b.scrollTop) <= 2, `before ${b.scrollTop} after ${bNow.scrollTop}`);

// 三、离底很近时收起（内容变矮会把越界的 scrollTop 夹回）：视线仍不动，不被贴底拽走
await evalJs(`(() => { const d = document.querySelector('details[data-probe="1"]'); d.open = true; return true; })()`);
await sleep(600);
await evalJs(`(() => { const h = ${host}; h.scrollTop = h.scrollHeight - h.clientHeight - 60; return true; })()`);
await sleep(600);
const c = await evalJs(mark);
await evalJs(`document.querySelector('details[data-probe="1"] > summary').click(); true`);
await sleep(1200);
const cNow = await evalJs(after);
check("离底很近时收起高块，视线不动", c.ok && cNow.ok && Math.abs(cNow.top - c.top) <= 4, `before top=${c.top} after=${cNow.top}`);

// 四、收起态的块在视口上方展开：视线同样不动
await sleep(300);
await evalJs(
  `(() => { const d = document.querySelector('details[data-probe="1"]'); const h = ${host}; h.scrollTop += d.getBoundingClientRect().top - h.getBoundingClientRect().top + 300; return true; })()`
);
await sleep(600);
const d = await evalJs(mark);
await evalJs(`document.querySelector('details[data-probe="1"] > summary').click(); true`);
await sleep(1200);
const dNow = await evalJs(after);
check("展开一块在视口上方的高块，视线不动", d.ok && dNow.ok && Math.abs(dNow.top - d.top) <= 4, `before top=${d.top} after=${dNow.top}`);

// 五、减少动效时是瞬间换高（无头浏览器默认如此）：基线若记在改之后，等于没托。重做第一组的动作
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
await waitFor(`matchMedia("(prefers-reduced-motion: reduce)").matches`, 5000);
await evalJs(`(() => { const d = document.querySelector('details[data-probe="1"]'); d.open = true; return true; })()`);
await sleep(400);
await evalJs(
  `(() => { const d = document.querySelector('details[data-probe="1"]'); const h = ${host}; h.scrollTop += d.getBoundingClientRect().bottom - h.getBoundingClientRect().top + 200; return true; })()`
);
await sleep(600);
const e = await evalJs(mark);
const eH = await evalJs(
  `(() => { const d = document.querySelector('details[data-probe="1"]'); return Math.round(d.getBoundingClientRect().height); })()`
);
await evalJs(`document.querySelector('details[data-probe="1"] > summary').click(); true`);
await sleep(600);
const eNow = await evalJs(after);
const eHNow = await evalJs(
  `(() => { const d = document.querySelector('details[data-probe="1"]'); return Math.round(d.getBoundingClientRect().height); })()`
);
check(
  "减少动效时收起视口上方的高块，视线不动",
  e.ok && eNow.ok && Math.abs(eNow.top - e.top) <= 4,
  `before top=${e.top} after=${eNow.top}`
);
check(
  "减少动效时 scrollTop 正好补回块收短的那截",
  eNow.ok && Math.abs(e.scrollTop - eNow.scrollTop - (eH - eHNow)) <= 40,
  `block ${eH}→${eHNow}, scroll ${e.scrollTop}→${eNow.scrollTop}`
);

await close();
