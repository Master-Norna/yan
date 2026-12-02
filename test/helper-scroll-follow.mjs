// 差遣面板：真的跑两名帮手，从桥接逐段放出正文，让每次小步上翻都撞上下一轮绘制。
import { connect, check, PAGE } from "./lib.mjs";
const { send, evalJs, waitFor, close } = await connect();
const model = "http://127.0.0.1:8798";
const seed = {
  version: 5,
  settings: { name: "测", theme: "light", inkMotion: "off", activeProfileId: "p1", autoTitle: false },
  profiles: [{ id: "p1", source: "custom", name: "假模型", model: "fake", baseUrl: `${model}/v1`, apiKey: "k", maxTokens: 8192 }],
  conversations: [],
  library: [],
  drafts: {}
};
const panel = 'document.querySelector("#helperModal")',
  stage = 'document.querySelector("#helperScroll")',
  body = 'document.querySelector("#helperPanelBody")',
  gap = `(${stage}.scrollHeight - ${stage}.clientHeight - ${stage}.scrollTop)`,
  top = `${stage}.scrollTop`;
const click = selector => evalJs(`document.querySelector(${JSON.stringify(selector)}).click(); true`);
const frames = () => evalJs(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);
async function wheel(deltaY) {
  // 落在纸外但仍在滚动容器内，避开思绪、工具输出等自己的滚动框。
  const at = await evalJs(`(r => ({ x: r.left + 12, y: r.top + r.height / 2 }))(${stage}.getBoundingClientRect())`);
  await send("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY });
  await frames();
}
async function grow(helper, lines = 1) {
  const response = await fetch(`${model}/helper-scroll-grow?helper=${helper}&lines=${lines}`);
  if (!response.ok) throw Error(`没有正在流式作答的帮手 ${helper}：${response.status}`);
  const marker = await response.text();
  await waitFor(`${body}.textContent.includes(${JSON.stringify(marker)})`);
  return evalJs(`({ top: ${top}, gap: ${gap}, status: ${panel}.dataset.status })`);
}
try {
  await send("Page.navigate", { url: PAGE + "preview.html" });
  await evalJs(`localStorage.setItem("yan-chat-v1", JSON.stringify(${JSON.stringify(seed)})); true`);
  await send("Page.navigate", { url: PAGE });
  await evalJs(`(i => { i.value = "HELPERSCROLL"; i.dispatchEvent(new Event("input")); })(document.querySelector("#welcomeInput")); true`);
  await click("#welcome .send-trigger");
  const markers = '#messages .tool-step-delegate[data-status="running"]';
  await waitFor(`document.querySelectorAll(${JSON.stringify(markers)}).length === 2`);
  await evalJs(`(() => {
    const heads = [...document.querySelectorAll(${JSON.stringify(markers)})];
    // 两名帮手并行，谁先落进行迹不定；用例要的是甲
    const wanted = heads.find(head => head.querySelector(":scope > .tool-step-head .tool-title")?.textContent === "甲") || heads[0];
    wanted.querySelector(":scope > .tool-step-head").click();
    return true;
  })()`);
  // 慢机上点开那一刻正文还没写进纸面：首趟不到一屏时面板会一路跟到底（这是刻意的），
  // 此时直接等「有一屏余量」会等成永远贴底。先等正文真的画出来，再滚回纸顶。
  await waitFor(`document.querySelector("#helperTitle").textContent === "甲" && ${body}.textContent.includes("甲起笔")`);
  await wheel(10000); // 先到底：贴底还没发生时 scrollTop 仍是 0，上翻关不掉跟随
  await wheel(-10000);
  await waitFor(`${gap} > 200`);
  await evalJs(
    `window.__trustedUp = 0; ${stage}.addEventListener("wheel", e => { if (e.isTrusted && e.deltaY < 0) window.__trustedUp++; }); true`
  );
  await wheel(10000);
  await waitFor(`${gap} < 2`);
  const bottom = await grow("A");
  check("a running helper follows new content at the bottom", bottom.status === "running" && bottom.gap < 2, JSON.stringify(bottom));

  const readings = [];
  for (let i = 0; i < 8; i++) {
    const before = await evalJs(top);
    await wheel(-3);
    const moved = await evalJs(top);
    const refreshed = await grow("A");
    readings.push({ before, moved, ...refreshed });
  }
  const trusted = await evalJs("window.__trustedUp");
  check(
    "eight trusted 3px upward wheel steps stay up across eight live repaints",
    trusted === 8 && readings.every(r => r.status === "running" && r.moved < r.before && Math.abs(r.top - r.moved) <= 1),
    `trusted=${trusted} ${JSON.stringify(readings)}`
  );

  // 往下回到 80px 内即接着跟，不要求追上正在长的最后一像素。
  const beforeDown = await evalJs(gap);
  if (beforeDown > 80) await wheel(beforeDown - 60);
  const near = await evalJs(gap);
  const followed = await grow("A");
  check("scrolling down near the bottom resumes following", near > 48 && near < 80 && followed.gap < 2, `${near} → ${followed.gap}`);

  await click('#helperNav [data-helper-step="1"]');
  await waitFor(
    `document.querySelector("#helperTitle").textContent === "乙" && ${panel}.dataset.status === "running" && ${body}.textContent.includes("乙起笔")`
  );
  const switched = await grow("B", 40);
  check(
    "switching to a short running helper follows as it grows past one screen",
    switched.status === "running" && switched.top > 200 && switched.gap < 2,
    JSON.stringify(switched)
  );

  await click('#helperNav [data-helper-step="-1"]');
  await waitFor(`document.querySelector("#helperTitle").textContent === "甲" && ${panel}.dataset.status === "running"`);
  const reopened = await grow("A");
  check(
    "switching back opens at the first errand without jumping to the live tail",
    reopened.top < 2 && reopened.gap > 200,
    JSON.stringify(reopened)
  );
} finally {
  close();
}
