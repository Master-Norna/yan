// 页内可视化：只剩一条路——自足的 HTML 在隔离沙箱里就地渲染，与正文同一张纸（色板取自言、底透明、高度随内容）。
// 图表用 yan:echarts、流程图用 <pre class="mermaid">；旧对话里的 ```mermaid / ```echarts 围栏换成等价的 HTML 照样成图；换主题就地换色
import { connect, check, sleep, PAGE } from "./lib.mjs";
const { send, evalJs, waitFor, shot, close } = await connect();
await send("Page.navigate", { url: PAGE + "preview.html" });
await sleep(600);
await evalJs(
  `localStorage.setItem("yan-chat-v1", JSON.stringify({ version: 5, settings: { name: "测", theme: "light", inkMotion: "off", activeProfileId: "p1", autoTitle: false }, profiles: [{ id: "p1", source: "custom", name: "假模型", model: "fake", baseUrl: "http://127.0.0.1:8798/v1", apiKey: "k", temperature: .7, maxTokens: 8192, quota: "", usedTokens: 0, systemPrompt: "" }], conversations: [], library: [], drafts: {} })); true`
);
await send("Page.navigate", { url: PAGE });
await sleep(1200);
await evalJs(
  `document.querySelector("#welcomeInput").value = "VIZDEMO 画几张"; document.querySelector("#welcomeInput").dispatchEvent(new Event("input")); document.querySelector("#welcome .send-trigger").click(); true`
);
await waitFor(`document.querySelector(".message.assistant")?.dataset.status === "complete"`, 20000);
await waitFor(
  `[...document.querySelectorAll(".html-app")].length === 4 && [...document.querySelectorAll(".html-app")].every(a => a.dataset.appState === "ready" || a.dataset.appState === "error")`,
  20000
).catch(() => {});
// 块高由块里的 ResizeObserver 报来（见 sizeHtmlApp），CSS 给这个高带 0.24 秒过渡：读真实几何会抢在过渡中间，
// 读到样式里的默认高（快的机器更容易中——它 ready 得早）。等真实几何追上设定高再量，既避开过渡时序，也守住实际布局。
// 光等一次「对上了」还不够：内容晚定型时会在对上的下一瞬把高从 78 报成 84（12-03 主干 3cd8f5fc 的 macOS 2/2 就这么红了一条，
// 日志里 height 78 / expectedHeight 84），内联高立刻改成 84、过渡才刚起步，随后那次求值就量到这对不上。
// 改为等内联高连着 350ms 没再变、且几何与之相符，并在满足的那一刻把数据定在页内——量与判之间便没有缝。
await waitFor(
  `(() => {
    const apps = [...document.querySelectorAll(".html-app")];
    if (apps.length !== 4) return false;
    const stages = apps.map(a => a.querySelector(".html-app-stage")), now = performance.now();
    const key = stages.map(s => s.style.height).join("|"), still = window.__vizStill || (window.__vizStill = { key: "", since: 0 });
    if (still.key !== key) { still.key = key; still.since = now; return false; }
    if (now - still.since < 350) return false;
    if (!stages.every(s => s.style.height && Math.abs(s.getBoundingClientRect().height - parseFloat(s.style.height)) < 1)) return false;
    window.__vizApps = apps.map(a => ({ state: a.dataset.appState, label: a.querySelector(".code-lang").textContent, detail: a.querySelector(".code-lang").title, height: a.querySelector(".html-app-stage").getBoundingClientRect().height, expectedHeight: parseFloat(a.querySelector(".html-app-stage").style.height) }));
    return true;
  })()`,
  8000
).catch(() => {});
const apps = JSON.parse(
  await evalJs(
    `JSON.stringify(window.__vizApps || [...document.querySelectorAll(".html-app")].map(a => ({ state: a.dataset.appState, label: a.querySelector(".code-lang").textContent, detail: a.querySelector(".code-lang").title, height: a.querySelector(".html-app-stage").getBoundingClientRect().height, expectedHeight: parseFloat(a.querySelector(".html-app-stage").style.height) })))`
  )
);
check(
  "all four blocks mount as html apps and run without error",
  apps.length === 4 && apps.every(a => a.state === "ready"),
  JSON.stringify(apps)
);
check("no mermaid / echarts is loaded into the page itself", await evalJs(`!window.mermaid && !window.echarts`));
// 工具条的三枚都靠笔意小画说话，缺一枚就成了空白键：图标名在 BRUSH_ICONS 里找不到时 brushIcon 画的是空 svg
check(
  "every toolbar glyph on an inline work is actually drawn",
  await evalJs(
    `[...document.querySelectorAll(".html-app [data-app-restart], .html-app [data-app-download], .html-app [data-work-expand]")].every(b => (b.querySelector("svg")?.innerHTML || "").trim().length > 0)`
  )
);
check(
  "each block takes the height of its content instead of a fixed box",
  apps.every(a => a.height > 40 && a.height < 520 && Math.abs(a.height - a.expectedHeight) < 1) &&
    new Set(apps.map(a => Math.round(a.height))).size > 1,
  JSON.stringify(apps)
);
await sleep(400);
await shot("viz-light.png");
// 换成暗色：已在页上的交互内容就地换色，不重跑（appId 不变）
const ids = await evalJs(`[...document.querySelectorAll(".html-app")].map(a => a.dataset.appId).join()`);
await evalJs(`document.querySelector("#themeToggle").click(); true`);
await sleep(1600);
check(
  "switching theme keeps the same running apps",
  (await evalJs(`[...document.querySelectorAll(".html-app")].map(a => a.dataset.appId).join()`)) === ids
);
await shot("viz-dark.png");
// 全屏：滚到中段再展开，那一块铺满窗口（四边各留 16px），点「收起」能退出
await evalJs(
  `document.querySelector("#chatScroll").scrollTop = 400; [...document.querySelectorAll(".html-app [data-work-expand]")].at(-1).click(); true`
);
await sleep(300);
// 滚动区的顶端渐隐（mask）会把里面的东西按滚动区的框裁掉：全屏时必须撤掉，不然只剩滚动区那一块、「收起」被裁在外面
const full = await evalJs(
  `(a => { const r = a.getBoundingClientRect(); return { rect: [r.left, r.top, innerWidth - r.right, innerHeight - r.bottom].map(Math.round), mask: getComputedStyle(document.querySelector("#chatScroll")).maskImage } })(document.querySelector(".work-expanded"))`
);
check(
  "fullscreen covers the window, unclipped by the scroll fade",
  full.rect.every(v => v === 16) && full.mask === "none",
  JSON.stringify(full)
);
await evalJs(`document.querySelector(".work-expanded [data-work-expand]").click(); true`);
await sleep(200);
check(
  "收起 leaves fullscreen",
  await evalJs(`!document.querySelector(".work-expanded") && !document.documentElement.classList.contains("work-mode")`)
);
// 焦点在可视化里时按 Esc：iframe 转告父页，照样退出全屏
await evalJs(
  `[...document.querySelectorAll(".html-app [data-work-expand]")].at(-1).click(); document.querySelector(".work-expanded iframe").focus(); true`
);
await sleep(200);
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
await waitFor(`!document.querySelector(".work-expanded")`, 3000).catch(() => {});
check("Esc inside the visualization leaves fullscreen", await evalJs(`!document.querySelector(".work-expanded")`));
close();
