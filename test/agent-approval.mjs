// 通过 CDP 驱动无头 Edge，跑一遍执事模式：发送 → 工具调用 → 等待确认 → 运行 → 收尾；再测跳过、停止、多轮工具调用
import { mkdirSync, writeFileSync } from "node:fs";
import { shellCommand } from "./helpers/shell-command.mjs";
import { connect, check, sleep, PAGE, WORK, TMP } from "./lib.mjs";
const { send, evalJs, waitFor, shot, close } = await connect();
const greetingCommand = shellCommand("Write-Output '你好，世界'", "printf '你好，世界\n'");
// 先在不跑 support.js 的同源页面写入配置（主页面离开时会把内存里的旧 store 存回去，覆盖掉写入）
await send("Page.navigate", { url: PAGE + "preview.html" });
// 写入模型配置与执事默认目录，再打开主页面
await evalJs(
  `localStorage.setItem("yan-chat-v1", JSON.stringify({ version: 4, settings: { name: "测", theme: "light", inkMotion: "off", mode: "work", activeProfileId: "p1", pendingWorkdir: ${JSON.stringify(WORK)}, autoTitle: true }, profiles: [{ id: "p1", source: "custom", name: "假模型", model: "fake", baseUrl: "http://127.0.0.1:8798/v1", apiKey: "k", temperature: .7, maxTokens: 8192, quota: "100k", usedTokens: 0, systemPrompt: "" }], conversations: [], library: [], drafts: {} })); true`
);
await send("Page.navigate", { url: PAGE });
check("boot: bridge connected", await evalJs(`__yanBridgeFetch("/api/store/config/load", "{}").then(r => r.ok, () => false)`));
console.log(
  "  debug:",
  await evalJs(
    `JSON.stringify({ mode: __yanState().settings.mode, welcomeMode: document.querySelector("#welcomeMode").textContent, chipHidden: document.querySelector("#workdirChip").className, chipText: document.querySelector("#workdirChip .chip-text").textContent, seal: document.querySelector("#brandMark")?.dataset.mode })`
  )
);
check(
  "work mode chip visible",
  await evalJs(
    `!document.querySelector("#workdirChip").classList.contains("hidden") && document.querySelector("#welcomeMode").textContent === "执事"`
  )
);

// ---- 场景 1：问而后行 → 运行
await evalJs(
  `document.querySelector("#welcomeInput").value = "帮我打个招呼"; document.querySelector("#welcomeInput").dispatchEvent(new Event("input")); document.querySelector("#welcome .send-trigger").click(); true`
);
await waitFor(
  `!!document.querySelector('#approvalBar [data-approve="run"]') && !!document.querySelector('.tool-step[data-status="pending"]')`
);
check(
  "the pending row only marks 待你定夺; the bar carries the command and buttons",
  await evalJs(
    `(s => !s.querySelector("[data-approve], .tool-cmd-preview") && s.querySelector(".tool-meta").textContent === "待你定夺")(document.querySelector('.tool-step[data-status="pending"]'))`
  )
);
check("tool stack forced open", await evalJs(`document.querySelector(".tool-stack").open`));
check("work strip leaves 等待确认 to the approval bar", await evalJs(`!document.querySelector("#helperBar .work-notice")`));
check("sidebar waiting marker", await evalJs(`!!document.querySelector(".history-state.waiting")`));
check("meta 待你定夺", (await evalJs(`document.querySelector(".tool-stack-meta").textContent`)) === "待你定夺");
check(
  "approval bar above composer shows the command",
  await evalJs(
    `!document.querySelector("#approvalBar").classList.contains("hidden") && document.querySelector("#approvalBar .approval-cmd").textContent === ${JSON.stringify(greetingCommand)} && document.querySelector("#approvalBar").dataset.stepId === document.querySelector('.tool-step[data-status="pending"]').dataset.stepId`
  )
);
// 请示条入场时输入区还在长高；留白由 ResizeObserver 在下一帧跟上，等它站定再量
await sleep(500);
check(
  "jump-to-latest button clears the taller composer area",
  await evalJs(
    `parseInt(getComputedStyle(document.querySelector("#jumpBottom")).bottom) >= document.querySelector("#composerArea").offsetHeight + 10`
  ),
  await evalJs(
    `getComputedStyle(document.querySelector("#jumpBottom")).bottom + " vs " + document.querySelector("#composerArea").offsetHeight`
  )
);
check(
  "chat scroll padding follows the taller composer area",
  await evalJs(
    `parseInt(getComputedStyle(document.querySelector("#chatScroll")).paddingBottom) >= document.querySelector("#composerArea").offsetHeight`
  )
);
await evalJs(
  `(i => { i.value = ""; i.focus(); i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })(document.querySelector("#chatInput")); true`
);
await waitFor(`document.querySelector('.message.assistant')?.dataset.status === "complete"`);
check(
  "Enter on an empty composer approved the command; bar gone",
  await evalJs(
    `document.querySelector("#approvalBar").classList.contains("hidden") || document.querySelector("#approvalBar").classList.contains("leaving")`
  )
);
// 收尾后停一拍才收（见 settleDetails），等它收起来
await waitFor(`!document.querySelector(".tool-stack").open`, 4000).catch(() => {});
check(
  "work trail collapses after completion with a duration label",
  await evalJs(
    `!document.querySelector(".tool-stack").open && document.querySelector(".tool-stack").classList.contains("is-work") && /^行迹 · /.test(document.querySelector(".tool-stack-label").textContent)`
  ),
  await evalJs(`document.querySelector(".tool-stack-label").textContent`)
);
console.log(
  "  dom:",
  await evalJs(
    `(m => ({ cut: m?.dataset.cut, stable: m?.querySelector(".md-stable")?.textContent, tail: m?.querySelector(".md-tail")?.textContent, kids: [...document.querySelector(".assistant-block").children].map(n => n.className) }))(document.querySelector(".assistant-block > .markdown"))`
  )
);
const layout = await evalJs(
  `({ note: document.querySelector(".trail-group .trail-note")?.textContent.trim(), main: document.querySelector(".assistant-block > .markdown")?.textContent.trim(), groups: document.querySelectorAll(".trail-group").length, at: __yanState().conversations[0].messages.at(-1).steps.map(s => s.at) })`
);
check(
  "narration before the call sits inside the timeline, summary outside",
  layout.note === "我先执行一条指令。" && layout.main?.startsWith("指令结果"),
  JSON.stringify(layout)
);
await evalJs(`document.querySelector(".tool-stack > summary").click(); true`);
await sleep(400);
check(
  "opening the trail: command output is folded by default (only listings and diffs open)",
  await evalJs(
    `document.querySelector(".tool-stack").open && document.querySelector(".tool-step").classList.contains("folded") && getComputedStyle(document.querySelector(".tool-step .tool-output")).display === "none"`
  )
);
await evalJs(`document.querySelector(".tool-step .tool-step-head").click(); true`);
check("clicking the head unfolds the output", await evalJs(`!document.querySelector(".tool-step").classList.contains("folded")`));
await evalJs(`document.querySelector(".tool-step .tool-step-head").click(); true`);
check("clicking again folds it", await evalJs(`document.querySelector(".tool-step").classList.contains("folded")`));
await evalJs(`document.querySelector(".tool-step .tool-step-head").click(); true`);
const step1 = await evalJs(
  `(s => ({ status: s.dataset.status, meta: s.querySelector(".tool-meta").textContent, output: s.querySelector(".tool-output")?.textContent }))(document.querySelector(".tool-step"))`
);
check(
  "step completed with output",
  step1.status === "done" && /^[\d.]+s/.test(step1.meta) && step1.output.includes("你好，世界"),
  JSON.stringify(step1)
);
const text1 = await evalJs(`document.querySelector(".message.assistant .assistant-block > .markdown").textContent`);
check("final answer references tool result", text1.includes("指令结果：成功"), text1);
check("stack meta after completion", (await evalJs(`document.querySelector(".tool-stack-meta").textContent`)) === "1 步");
check("waiting marker cleared", await evalJs(`!document.querySelector(".history-state.waiting, .history-state.running")`));
check(
  "the conversation is bound to the workdir",
  await evalJs(`(__yanState().conversations.find(c => c.workdir)?.workdir || "").toLowerCase().includes("work")`)
);
await sleep(600);
check("auto title applied", (await evalJs(`document.querySelector("#chatTitle").textContent`)) === "测试标题");

// ---- 场景 2：跳过
await evalJs(
  `document.querySelector("#chatInput").value = "再来一次"; document.querySelector("#chatInput").dispatchEvent(new Event("input")); document.querySelector("#chatSend").click(); true`
);
await waitFor(
  `document.querySelectorAll('.tool-step[data-status="pending"]').length === 1 && !!document.querySelector('#approvalBar [data-approve="skip"]')`
);
await evalJs(`document.querySelector('#approvalBar [data-approve="skip"]').click(); true`);
await waitFor(`[...document.querySelectorAll('.message.assistant')].at(-1)?.dataset.status === "complete"`);
const step2 = await evalJs(
  `(s => ({ status: s.dataset.status, meta: s.querySelector(".tool-meta").textContent }))([...document.querySelectorAll(".tool-step")].at(-1))`
);
check("skipped step state", step2.status === "skipped" && step2.meta === "", JSON.stringify(step2));
check(
  "model told about skip",
  (await evalJs(`[...document.querySelectorAll(".message.assistant .markdown")].at(-1).textContent`)).includes("被跳过")
);
check(
  "stack meta counts skip",
  (await evalJs(`[...document.querySelectorAll(".tool-stack-meta")].at(-1).textContent`)) === "1 步 · 1 跳过"
);

// ---- 场景 3：等待确认时停止生成 → 步骤收束，无残留转圈
await evalJs(
  `document.querySelector("#chatInput").value = "第三次"; document.querySelector("#chatInput").dispatchEvent(new Event("input")); document.querySelector("#chatSend").click(); true`
);
await waitFor(`document.querySelectorAll('.tool-step[data-status="pending"]').length === 1`);
await evalJs(`document.querySelector("#chatSend").click(); true`);
await sleep(400);
const step3 = await evalJs(
  `(s => ({ status: s.dataset.status, meta: s.querySelector(".tool-meta").textContent, hasButtons: !!s.querySelector("[data-approve]") }))([...document.querySelectorAll(".tool-step")].at(-1))`
);
check("stop settles pending step", step3.status === "skipped" && step3.meta === "已止" && !step3.hasButtons, JSON.stringify(step3));
check("message stopped", (await evalJs(`[...document.querySelectorAll('.message.assistant')].at(-1)?.dataset.status`)) === "stopped");
check("send button back to 寄", (await evalJs(`document.querySelector("#chatSend").textContent`)) === "寄");

// ---- 场景 4：三档切到径行 + 多轮工具调用
await evalJs(`document.querySelector("#openSettings")?.click() || document.querySelector('[data-open-settings]')?.click(); true`);
await sleep(300);
await evalJs(`document.querySelector('.tab-btn[data-tab="tools"]')?.click(); true`);
await sleep(200);
check(
  "obsolete tool settings are absent",
  await evalJs(`!document.querySelector("#settingToolRounds, #settingSubRounds, [data-setting=archiveRead]")`)
);
await evalJs(`document.querySelector("#closeSettings").click(); true`);
await sleep(300);
await evalJs(`document.querySelector("#workAuto").click(); true`);
check("first policy step is automatic review", (await evalJs(`document.querySelector("#workAuto").textContent`)) === "审而后行");
await evalJs(`document.querySelector("#workAuto").click(); true`);
check("second policy step is auto-run", (await evalJs(`document.querySelector("#workAuto").textContent`)) === "径行");
mkdirSync(WORK, { recursive: true });
for (let i = 0; i < 14; i++) writeFileSync(`${WORK}/file-${i}.txt`, "x");
await evalJs(
  `document.querySelector("#chatInput").value = "LOOP"; document.querySelector("#chatInput").dispatchEvent(new Event("input")); document.querySelector("#chatSend").click(); true`
);
await waitFor(`[...document.querySelectorAll('.message.assistant')].at(-1)?.dataset.status === "complete"`, 60000);
const last = await evalJs(
  `(a => ({ steps: a.querySelectorAll(".tool-step").length, text: a.querySelector(".markdown").textContent.slice(-60) }))([...document.querySelectorAll('.message.assistant')].at(-1))`
);
check("model completes all twelve tool rounds", last.steps === 12 && /十二轮完成/.test(last.text), JSON.stringify(last));
const folds = await evalJs(
  `(a => ({ folded: a.querySelectorAll(".tool-step.folded").length, foldable: a.querySelectorAll(".tool-step.foldable").length, lines: (a.querySelector(".tool-step .tool-output")?.textContent || "").split("\\n").length }))([...document.querySelectorAll('.message.assistant')].at(-1))`
);
// 长输出默认露前 10 行，底下一行「展开全部」；点它看全、再点回到前 10 行
check(
  "long directory listings show 10 lines by default",
  folds.folded === 0 && folds.foldable === 12 && folds.lines === 10,
  JSON.stringify(folds)
);
check(
  "a 展开全部 line follows the clipped output",
  /^展开全部 · \d+ 行$/.test(
    await evalJs(`[...document.querySelectorAll('.message.assistant')].at(-1).querySelector(".tool-step .tool-more")?.textContent || ""`)
  )
);
const longStep = `[...document.querySelectorAll('.message.assistant')].at(-1).querySelector(".tool-step")`,
  moreButton = `${longStep}.querySelector("[data-step-more]")`;
const enterMore = async () => {
  const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  await send("Input.dispatchKeyEvent", { type: "keyDown", ...key, text: "\r" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
};
await evalJs(`${moreButton}.focus(); true`);
await enterMore();
check(
  "展开全部 reveals every line and leaves focus on the clip button",
  await evalJs(
    `${longStep}.querySelector(".tool-output").textContent.split("\\n").length > 10 && ${moreButton}.textContent === "只看前 10 行" && document.activeElement === ${moreButton}`
  )
);
await enterMore();
check(
  "clipping again shows 10 lines and keeps the button focused",
  await evalJs(
    `${longStep}.querySelector(".tool-output").textContent.split("\\n").length === 10 && document.activeElement === ${moreButton}`
  )
);

// ---- 场景 5：刷新后恢复（把一条消息伪造成 streaming + pending，存下再刷新）
await evalJs(
  `(() => { const s = __yanState(); const c = s.conversations[0]; c.messages.push({ id: "u9", role: "user", content: "x", timestamp: new Date().toISOString() }, { id: "a9", role: "assistant", content: "", timestamp: new Date().toISOString(), status: "streaming", modelName: "假模型", steps: [{ id: "s9", name: "run_command", arguments: "{}", title: "dir", status: "pending" }] }); __yanSave(); return true; })()`
);
await sleep(1500);
await send("Page.navigate", { url: PAGE });
// 刷新前那一页若有一笔租约没送到桥接（机器慢时离页的 keepalive 容易被丢），桥接仍当它活着：这段先停在
// 「生成中」，要等租约过期才收束（server/chats.js 的 LEASE_MS，15 秒）。先等开页把事件绑上（bindEvents 在
// 第一次报到之后），再给足这段租约的时间；量到的状态写进失败信息，下次红了直接看得出停在哪。
await waitFor(`typeof document.querySelector("#openLibrary")?.onclick === "function"`, 30000);
const readA9 = `(() => { if (typeof __yanState !== "function") return { status: "booting" }; const m = __yanState().conversations.flatMap(c => c.messages).find(m => m.id === "a9"); return m ? { status: m.status, step: m.steps?.[0]?.status, result: m.steps?.[0]?.result } : { status: "missing" }; })()`;
let recovered = await evalJs(readA9);
for (let waited = 0; waited < 25000 && recovered.status !== "interrupted"; waited += 250) {
  await sleep(250);
  recovered = await evalJs(readA9);
}
check(
  "reload settles pending step",
  recovered.status === "interrupted" && recovered.step === "skipped" && recovered.result === "连接中断",
  JSON.stringify(recovered)
);
close();
