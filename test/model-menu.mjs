// 模型菜单（设计稿/148）：主栏只列模型；预设、思考深度各一栏，指上浮出竖列，斜着移过去不丢，移开即收；窄屏就地摊开
import { connect, check, sleep, PAGE } from "./lib.mjs";
const { send, evalJs, waitFor, close } = await connect();
const profile = (id, name) => ({
  id,
  source: "custom",
  name,
  model: "fake",
  baseUrl: "http://127.0.0.1:8798/v1",
  apiKey: "k",
  temperature: 0.7,
  maxTokens: 8192,
  quota: "100k",
  usedTokens: 0,
  systemPrompt: "",
  reasoningLevels: ["low", "medium", "high"]
});
await send("Page.navigate", { url: PAGE + "preview.html" });
await sleep(600);
await evalJs(
  `localStorage.setItem("yan-chat-v1", JSON.stringify({ version: 4, settings: { name: "测", theme: "light", inkMotion: "off", mode: "chat", activeProfileId: "p1", autoTitle: false, presets: [{ id: "s1", name: "自动化", prompt: "照章办事" }] }, profiles: ${JSON.stringify([profile("p1", "甲模型"), profile("p2", "乙模型")])}, conversations: [], library: [], drafts: {} })); true`
);
await send("Page.navigate", { url: PAGE });
await sleep(1200);
const center = selector =>
  evalJs(
    `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`
  );
const moveTo = async selector => {
  const { x, y } = await center(selector);
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
};
const FLY = name => `#modelMenu [data-fly="${name}"]`,
  subOf = name => `document.querySelector(${JSON.stringify(FLY(name))}).nextElementSibling`,
  shown = name => `!${subOf(name)}.classList.contains("hidden")`;
try {
  await evalJs(`document.querySelector("#welcome .model-trigger").click(); true`);
  await waitFor(`!document.querySelector("#modelMenu").classList.contains("hidden")`);
  const main = () =>
    evalJs(
      `[...document.querySelectorAll("#modelMenu > * > button, #modelMenu > button")].filter(b => b.offsetParent).map(b => b.querySelector(".model-option-name")?.textContent || b.firstElementChild?.textContent || b.textContent).join(",")`
    );
  check(
    "the main column lists models, then one row each for presets and depth",
    (await main()) === "甲模型,乙模型,预设,思考深度,模型设置",
    await main()
  );
  check("nothing is open at first", !(await evalJs(shown("preset"))) && !(await evalJs(shown("reasoning"))));
  check(
    "the depth row says 默认 at default",
    (await evalJs(`document.querySelector(${JSON.stringify(`${FLY("reasoning")} .model-fly-value`)}).textContent`)) === "默认"
  );

  await moveTo(FLY("reasoning"));
  await waitFor(shown("reasoning"));
  check("hovering a row opens its column", true);
  const column = await evalJs(
    `(() => { const items = [...${subOf("reasoning")}.querySelectorAll("button")].map(b => b.getBoundingClientRect()); return { vertical: items.every((r, i) => !i || r.top >= items[i - 1].bottom - 1), same: items.every(r => r.left === items[0].left), count: items.length }; })()`
  );
  check("depth levels stand in one vertical column", column.vertical && column.same && column.count === 3, JSON.stringify(column));
  const inView = await evalJs(
    `(() => { const r = ${subOf("reasoning")}.getBoundingClientRect(), m = document.querySelector("#modelMenu").getBoundingClientRect(); return r.left >= m.right && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()`
  );
  check("the column sits beside the menu, inside the window", inView);
  check(
    "default takes no row of its own: no empty row, and no level lit",
    await evalJs(
      `!document.querySelector('#modelMenu [data-reasoning=""]') && !${subOf("reasoning")}.querySelector(".active") && [...${subOf("reasoning")}.querySelectorAll("button")].every(b => b.textContent.trim())`
    )
  );

  // 从「思考深度」到「预设」：切栏有宽限，开着的先留一下。
  // 不在移开之后问一句「还开着没有」——那是又一次往返，慢机器（CI 的 macOS）上往返本身就可能超过 120ms 的宽限，
  // 问到时已经切走了（2026-12-03 主干 3cd8f5fc 那次 macOS 就这么红的）。改在页内量：指针落到预设行 → 思考深度栏被收起，隔了多久。
  await evalJs(`(() => {
    const sub = ${subOf("reasoning")}, row = document.querySelector(${JSON.stringify(FLY("preset"))});
    window.__flyGap = { at: 0, hiddenAt: 0 };
    row.addEventListener("mouseover", () => { window.__flyGap.at ||= performance.now(); }, true);
    new MutationObserver(() => {
      if (sub.classList.contains("hidden") && !window.__flyGap.hiddenAt) window.__flyGap.hiddenAt = performance.now();
    }).observe(sub, { attributes: true, attributeFilter: ["class"] });
    return true;
  })()`);
  await moveTo(FLY("preset"));
  await waitFor(`window.__flyGap.hiddenAt > 0`);
  const flyGap = await evalJs(`window.__flyGap.at && window.__flyGap.hiddenAt ? window.__flyGap.hiddenAt - window.__flyGap.at : NaN`);
  check(
    "switching rows waits a moment",
    flyGap >= 90,
    Number.isFinite(flyGap) ? `指针落到预设行到收栏相隔 ${Math.round(flyGap)}ms` : "没量到指针落行或收栏的时刻"
  );
  await waitFor(`${shown("preset")} && !(${shown("reasoning")})`);
  check("then the other row's column takes over", true);
  // 路过别的栏就到了浮列上：不换。两处坐标先量好，两次移出去一条也不等回话——等一次回话就要一次往返，
  // 慢机器上（CI 的 macOS）路过与落到浮列之间就超了切栏的宽限（120 ms），那一栏真被换上了
  const across = await center(FLY("reasoning")),
    onto = await center(`#modelMenu [data-preset="s1"]`);
  await Promise.all([
    send("Input.dispatchMouseEvent", { type: "mouseMoved", ...across }),
    send("Input.dispatchMouseEvent", { type: "mouseMoved", ...onto })
  ]);
  await sleep(250);
  const kept = (await evalJs(shown("preset"))) && !(await evalJs(shown("reasoning")));
  check(
    "moving across a row onto the open column keeps it",
    kept,
    kept
      ? ""
      : JSON.stringify({
          preset: await evalJs(shown("preset")),
          reasoning: await evalJs(shown("reasoning")),
          under: await evalJs(
            `(() => { const n = document.elementFromPoint(${onto.x}, ${onto.y}); return n ? (n.closest(".model-sub") ? "model-sub" : n.className || n.tagName) : "none"; })()`
          )
        })
  );

  await moveTo(FLY("reasoning"));
  await waitFor(shown("reasoning"));
  await moveTo(`#modelMenu [data-reasoning="high"]`);
  const { x, y } = await center(`#modelMenu [data-reasoning="high"]`);
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  await waitFor(`document.querySelector(${JSON.stringify(`${FLY("reasoning")} .model-fly-value`)}).textContent === "高"`);
  check("picking a level writes it on the row and keeps the column open", await evalJs(shown("reasoning")));
  check(
    "the picked level is marked, with a hint for going back",
    await evalJs(
      `(() => { const b = document.querySelector('#modelMenu [data-reasoning="high"]'); return b.classList.contains("active") && b.title === "再点一下退回默认"; })()`
    )
  );
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  await waitFor(`document.querySelector(${JSON.stringify(`${FLY("reasoning")} .model-fly-value`)}).textContent === "默认"`);
  check(
    "clicking the picked level again goes back to default, and the trigger drops the level",
    (await evalJs(`!${subOf("reasoning")}.querySelector(".active")`)) &&
      !(await evalJs(`document.querySelector("#welcome .model-trigger .model-extra").textContent`)).includes("思考")
  );

  await moveTo(`#modelMenu [data-profile="p2"]`);
  await waitFor(`!(${shown("reasoning")})`);
  check("moving onto a model closes the column", true);
  await moveTo(FLY("reasoning"));
  await waitFor(shown("reasoning"));
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 5 });
  await waitFor(`!(${shown("reasoning")})`);
  check("leaving the menu closes the column", true);
  check("the menu itself stays until clicked away", await evalJs(`!document.querySelector("#modelMenu").classList.contains("hidden")`));

  // 键盘：→ 开并落到选中的那项，← 收回
  await evalJs(
    `document.querySelector(${JSON.stringify(FLY("reasoning"))}).focus(); document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); true`
  );
  check("ArrowRight opens and focuses inside the column", await evalJs(`${subOf("reasoning")}.contains(document.activeElement)`));
  await evalJs(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); true`);
  check(
    "ArrowLeft closes and returns to the row",
    await evalJs(`!(${shown("reasoning")}) && document.activeElement === document.querySelector(${JSON.stringify(FLY("reasoning"))})`)
  );

  // 选预设：照旧换上、菜单收起
  await evalJs(`document.querySelector('#modelMenu [data-preset="s1"]').click(); true`);
  await waitFor(`document.querySelector("#modelMenu").classList.contains("hidden")`);
  check(
    "picking a preset still applies it and closes the menu",
    (await evalJs(`document.querySelector("#welcome .model-trigger .model-extra").textContent`)).includes("自动化")
  );

  // 矮窗里菜单往上开：点一档只该换点亮的那一档，不该让整张卡片闪一下——开层动画（menuRise）若被重播，
  // 卡片会从透明、偏下五像素再升起一遍。时刻记着菜单上的动画，点完再取，有从头播的就是闪了
  await send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 520, deviceScaleFactor: 1, mobile: false });
  // 这一节验的是「动画会不会被重播」，就得让动画真播起来：GitHub 的 Windows runner 是「减少动效」环境
  // （prefers-reduced-motion: reduce），不显式要，getAnimations() 恒空、断言会静默空过
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  await sleep(300);
  // 顺手守一条：点开菜单时那下「纸落案上」还在（别为了不重播把正常的开层动画也弄没）。
  // 分两句判：「定义还在」看计算样式（跨环境稳），「这里确实播了」看动画对象（环境不播时单报一句，别让下面那条静默空过）
  const opening = await evalJs(
    `(() => {
       const menu = document.querySelector("#modelMenu");
       document.querySelector("#welcome .model-trigger").click();
       return {
         running: menu.getAnimations().map(a => a.animationName).filter(Boolean),
         defined: getComputedStyle(menu).animationName
       };
     })()`
  );
  check("opening the menu keeps the drop-in animation defined", String(opening.defined).includes("menuRise"), JSON.stringify(opening));
  check("and it actually plays in this environment", opening.running.includes("menuRise"), JSON.stringify(opening));
  await waitFor(`!document.querySelector("#modelMenu").classList.contains("hidden")`);
  check("a short window makes the menu open upward", await evalJs(`document.querySelector("#modelMenu").classList.contains("drop-up")`));
  // 先等打开这次的开层动画跑完：否则抓到的是它自己还没播完的那一段，不是重播
  await sleep(400);
  check(
    "the opening animation has settled before we click",
    await evalJs(`document.querySelector("#modelMenu").getAnimations().length === 0`)
  );
  await evalJs(
    `(() => {
      const menu = document.querySelector("#modelMenu");
      window.__replays = [];
      const take = where => {
        for (const a of menu.getAnimations?.() || [])
          window.__replays.push([where, a.animationName || "?", Math.round(a.currentTime || 0), a.playState]);
      };
      window.__takeReplays = take;
      window.__replayOb = new MutationObserver(() => take("attr"));
      window.__replayOb.observe(menu, { attributes: true, attributeFilter: ["class", "style"] });
      return true;
    })()`
  );
  await evalJs(`document.querySelector('#modelMenu [data-reasoning="high"]').click(); true`);
  await sleep(120);
  const replays = await evalJs(`(() => { window.__replayOb.disconnect(); window.__takeReplays("settle"); return window.__replays; })()`);
  check("picking a level does not replay the menu's opening animation", replays.length === 0, JSON.stringify(replays.slice(0, 6)));
  check(
    "and the level is lit without the menu closing",
    (await evalJs(`!!document.querySelector('#modelMenu [data-reasoning="high"].active')`)) &&
      (await evalJs(`!document.querySelector("#modelMenu").classList.contains("hidden")`))
  );
  await send("Emulation.clearDeviceMetricsOverride");
  await sleep(200);
  await evalJs(`document.querySelector("#welcome .model-trigger").click(); true`);
  await sleep(200);

  // 窄屏：两边都放不下，就地摊开在栏下
  await send("Emulation.setDeviceMetricsOverride", { width: 360, height: 760, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  await evalJs(`document.querySelector("#welcome .model-trigger").click(); true`);
  await waitFor(`!document.querySelector("#modelMenu").classList.contains("hidden")`);
  await evalJs(`document.querySelector(${JSON.stringify(FLY("reasoning"))}).click(); true`);
  check("on a narrow window the column unfolds in place", await evalJs(`${subOf("reasoning")}.classList.contains("inline")`));
  const fits = await evalJs(
    `(() => { const r = document.querySelector("#modelMenu").getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth; })()`
  );
  check("and nothing runs off the window", fits);
} finally {
  await send("Emulation.clearDeviceMetricsOverride").catch(() => {});
  await close();
}
