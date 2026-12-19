// 长活：一答之内工具往来撑满窗口时压成工作笔记接着做，而不是整段失败。
// 帮手（没填窗口，靠接口回「放不下」时压）与主答（填了窗口，送出前估到七成半就压）走的是同一处 readReply
import { mkdirSync, writeFileSync } from "node:fs";
import { connect, check, sleep, PAGE, WORK } from "./lib.mjs";
const { send, evalJs, waitFor, close } = await connect();
mkdirSync(WORK, { recursive: true });
for (let i = 0; i < 12; i++) writeFileSync(`${WORK}/big${i}.txt`, `file ${i}\n` + "abcdefgh ".repeat(900));
const stats = async () => (await fetch("http://127.0.0.1:8798/long-stats")).json();
const seed = () =>
  evalJs(
    `localStorage.setItem("yan-chat-v1", JSON.stringify({ version: 4, settings: { name: "测", theme: "light", inkMotion: "off", mode: "work", activeProfileId: "p1", pendingWorkdir: ${JSON.stringify(WORK)}, autoTitle: false }, profiles: [{ id: "p1", source: "custom", name: "假模型", model: "fake", baseUrl: "http://127.0.0.1:8798/v1", apiKey: "k", temperature: .7, maxTokens: 8192, quota: "", usedTokens: 0, systemPrompt: "" }], conversations: [], library: [], drafts: {} })); true`
  );
// done：等到最后一条回复写出这个记号才算完——帮手的回报另起一答，派活的那一答早就收尾了
const run = async (text, done = "") => {
  await evalJs(
    `document.querySelector("#welcomeInput").value = ${JSON.stringify(text)}; document.querySelector("#welcomeInput").dispatchEvent(new Event("input")); document.querySelector("#welcome .send-trigger").click(); true`
  );
  const last = `__yanState().conversations.find(c => c.messages[0]?.content === ${JSON.stringify(text)})?.messages.at(-1)`;
  await waitFor(
    `["complete", "error", "interrupted"].includes(${last}?.status) && ${last}.content.includes(${JSON.stringify(done)})`,
    60000
  );
  return evalJs(
    `(m => ({ status: m.status, content: m.content, error: m.error || "", steps: (m.steps || []).map(s => s.name + ":" + s.status + ":" + (s.result || "")) }))(${last})`
  );
};

// 帮手：没填窗口。请求超过假接口的上限就回 context_length_exceeded，页面压掉较早的往来再发，帮手读完十二个文件照常回报
await send("Page.navigate", { url: PAGE + "preview.html" });
await sleep(600);
await seed();
await send("Page.navigate", { url: PAGE });
await sleep(1200);
const sub = await run("LONGRUN-SUB 读十二个大文件", "LONGRUN-SUB done");
let s = await stats();
check("the helper hit the context limit at least once", (s.overflows.LONGSUB || 0) >= 1, JSON.stringify(s));
check(
  "each overflow was answered with a fold",
  (s.folds.LONGSUB || 0) >= (s.overflows.LONGSUB || 0) && s.folds.LONGSUB >= 1,
  JSON.stringify(s)
);
check(
  "the helper finished and reported after folding — task kept, work note in place of the old rounds",
  sub.status === "complete" && /LONGSUB done\|note:yes\|folded:yes\|task:yes/.test(sub.content),
  JSON.stringify(sub).slice(0, 400)
);
check("the helper ran all twelve reads", s.rounds.LONGSUB === 13, JSON.stringify(s));
const meta = await evalJs(`document.querySelector(".message.assistant .tool-step-delegate .tool-meta")?.textContent || ""`);
check("the errand marker says how many times it folded", /12 步 · 撮要 \d+ 回/.test(meta), meta);

// 主答：填了窗口（20k）。按接口报的提示用量估，到七成半就先压，一次「放不下」都不该撞上
await evalJs(
  `__yanState().profiles[0].contextWindow = 20000; (w => { document.querySelector("#newChat").click(); __yanState().settings.pendingWorkdir = w; })(__yanState().settings.pendingWorkdir); true`
);
await sleep(400);
const main = await run("LONGMAIN 依次读 big0.txt 到 big11.txt");
s = await stats();
check("the main answer folded before the window filled", (s.folds.LONGMAIN || 0) >= 1 && !s.overflows.LONGMAIN, JSON.stringify(s));
check(
  "the main answer completed with the note and its own question kept",
  main.status === "complete" && /LONGMAIN done\|note:yes\|folded:yes\|task:yes/.test(main.content),
  JSON.stringify(main).slice(0, 400)
);
const folds = main.steps.filter(x => x.startsWith("fold:done")).length;
check("each fold left a step in the trail", folds >= 1 && folds === s.folds.LONGMAIN, JSON.stringify({ steps: main.steps, s }));
const slip = await evalJs(
  `(el => el && { title: el.querySelector(".tool-title").textContent, meta: el.querySelector(".tool-meta").textContent, folded: el.classList.contains("folded"), stack: document.querySelector(".message.assistant .tool-stack.is-work > summary .tool-stack-meta")?.textContent || "" })([...document.querySelectorAll(".message.assistant .tool-step-fold")].at(-1))`
);
check(
  "the fold step reads as a note slip: what was folded, how much, folded shut",
  /^已删繁就简，前.+步并作一则笔记$/.test(slip?.title) &&
    /→ .+字$/.test(slip?.meta) &&
    slip?.folded &&
    /^12 步 · 撮要 \d+ 回$/.test(slip?.stack),
  JSON.stringify(slip)
);
check(
  "every read step stays on the page after folding",
  main.steps.filter(x => x.startsWith("read_file:done")).length === 12,
  main.steps.join(",")
);

// 自己撮要：执事做完一段调 fold，此前的往来换成它写的笔记；同一批里的另一步连同结果留在笔记之后，fold 那一下不留在历史里
await evalJs(
  `__yanState().profiles[0].contextWindow = 0; (w => { document.querySelector("#newChat").click(); __yanState().settings.pendingWorkdir = w; })(__yanState().settings.pendingWorkdir); true`
);
await sleep(400);
// 右下角的计数：作答中显示本答这一轮的请求大小。每隔一小段主动刷一次、记下读数——撮要压掉较早的往来后，计数应随之回落
// （假接口按请求里大文件还在不在报 45k / 15k）
await evalJs(
  `window.__gaugeTrail = []; window.__gaugeSampler = setInterval(() => { const g = document.querySelector("#contextGauge"); if (g) window.__gaugeTrail.push([g.querySelector(".context-gauge-value").textContent, g.title]); }, 80); true`
);
const selfAnswered = run("LONGSELF 读几个文件，读完一段自己撮要", "LONGSELF done");
// 作答中在菜单里另挑一个模型：这一段用的仍是开工时那个（没填窗口），计数里的窗口也得照它，
// 不能拿此刻挑的那家的窗口去比——否则一段 45k 的请求会被另一家的 5k 窗口量成 900%
{
  const selfConv = `__yanState().conversations.find(c => c.messages[0]?.content.startsWith("LONGSELF"))`;
  await waitFor(`document.querySelector("#contextGauge")?.title.includes("本答这一轮送出约")`, 20000);
  await evalJs(
    `(() => { const c = ${selfConv}; __yanState().profiles.push({ id: "p2", source: "custom", name: "小窗口", model: "fake", baseUrl: "http://127.0.0.1:8798/v1", apiKey: "k", temperature: .7, maxTokens: 8192, quota: "", usedTokens: 0, systemPrompt: "", contextWindow: 5000 }); c.profileId = "p2"; return true; })()`
  );
  await sleep(800);
  const swapped = await evalJs(
    `(() => { const g = document.querySelector("#contextGauge"), c = ${selfConv}; return { win: g.querySelector(".context-gauge-window").textContent, title: g.title, picked: c.profileId, status: c.messages.at(-1).status }; })()`
  );
  check(
    "the gauge keeps the running model's window after another is picked mid-answer",
    swapped.picked === "p2" && swapped.status !== "complete" && swapped.win === "" && !swapped.title.includes("占此模型窗口"),
    JSON.stringify(swapped)
  );
  await evalJs(`(() => { const c = ${selfConv}; c.profileId = "p1"; return true; })()`);
}
// 撮要刚落成、下一轮还没回包的当口：计数应当已经按折叠后的估算回落，而不是等接口报数。
// 等「fold 落定」（foldByModel 填上 step.fold，同一段里 onSize 已把估算交给计数），不是那一步工具本身的 done：
// 同批另有步骤要走（走桥接读文件、凑最短显示时长），那一段里计数还挂着上一轮的实测，等早了读到的是旧数
await waitFor(
  `(() => { const c = __yanState().conversations.find(c => c.messages[0]?.content.startsWith("LONGSELF")); return !!c?.messages.at(-1)?.steps?.some(s => s.name === "fold" && s.status === "done" && s.fold); })()`,
  20000
);
const atFold = await evalJs(
  `(() => { const g = document.querySelector("#contextGauge"), v = g.querySelector(".context-gauge-value").textContent, m = v.match(/^([\\d.]+)([kme])?$/); return { value: v, n: m ? Number(m[1]) * ({ k: 1000, m: 1000000, e: 100000000 }[m[2]] || 1) : 0, title: g.title }; })()`
);
const self = await selfAnswered;
check(
  "the gauge drops as soon as the model folds, before the next request reports back",
  atFold.title.includes("本答这一轮送出约") && atFold.n > 0 && atFold.n < 20000,
  JSON.stringify(atFold)
);
const gaugeTrail = await evalJs(`(clearInterval(window.__gaugeSampler), window.__gaugeTrail)`);
const live = gaugeTrail
  .filter(([, title]) => String(title).includes("本答这一轮送出约"))
  .map(([value]) => {
    const m = String(value).match(/^([\d.]+)([kme])?$/);
    return m ? Number(m[1]) * ({ k: 1000, m: 1000000, e: 100000000 }[m[2]] || 1) : 0;
  });
const peak = Math.max(0, ...live),
  peakAt = live.indexOf(peak);
check(
  "the gauge follows this answer's request size and drops after the model folds",
  live.length >= 3 && peak >= 40000 && live.slice(peakAt + 1).some(v => v > 0 && v * 2.5 <= peak),
  JSON.stringify({ n: live.length, peak, tail: live.slice(-6) })
);
check(
  "the model folded on its own: note in, old rounds out, the read in the same batch kept, its fold call gone",
  self.status === "complete" && self.content.includes("LONGSELF done|offered:yes|old:no|kept:yes|call:no|folded:yes"),
  JSON.stringify(self).slice(0, 400)
);
const selfSlip = await evalJs(
  `(el => el && { title: el.querySelector(".tool-title").textContent, meta: el.querySelector(".tool-meta").textContent, note: __yanState().conversations.find(c => c.messages[0]?.content.startsWith("LONGSELF")).messages.at(-1).steps.find(s => s.name === "fold").note })(document.querySelector(".message.assistant .tool-step-fold"))`
);
check(
  "its fold step reads like the automatic one and carries the model's note",
  selfSlip?.title === "已删繁就简，前二步并作一则笔记" && /→ .+字$/.test(selfSlip.meta) && selfSlip.note === "SELFNOTE 已读 big0、big1",
  JSON.stringify(selfSlip)
);

// 前文放不下：放不下的不是这一答的工具往来，而是此前的对话本身。主答把这一问之前的压成摘要（落成分隔，下一问也用得上）再发一回
const askHere = async text => {
  await evalJs(
    `document.querySelector("#chatInput").value = ${JSON.stringify(text)}; document.querySelector("#chatInput").dispatchEvent(new Event("input")); document.querySelector("#chatSend").click(); true`
  );
  const conv = `__yanState().conversations.find(c => c.messages.some(m => m.content === ${JSON.stringify(text)}))`;
  await waitFor(
    `(c => c?.messages.at(-1).role === "assistant" && ["complete", "error", "interrupted"].includes(c.messages.at(-1).status))(${conv})`,
    60000
  );
  return evalJs(
    `(c => ({ reply: c.messages.at(-1).content + (c.messages.at(-1).error || ""), status: c.messages.at(-1).status, roles: c.messages.map(m => m.role).join(",") }))(${conv})`
  );
};
// 往看着的这段里塞几问几答旧话（每条 n 个汉字，约 n token）
const stuff = (pairs, n, tag) =>
  evalJs(
    `(() => { const c = __yanState().conversations.find(c => c.messages[0]?.content === "LH-SEED 起个头"); for (let i = 0; i < ${pairs}; i++) c.messages.push({ id: "${tag}u" + i, role: "user", content: "旧问${tag}" + i + "：" + "字".repeat(${n}), timestamp: new Date().toISOString(), status: "complete" }, { id: "${tag}a" + i, role: "assistant", content: "旧答${tag}" + i + "：" + "字".repeat(${n}), timestamp: new Date().toISOString(), status: "complete", steps: [] }); return true; })()`
  );
// 没填窗口：请求撞上「放不下」，当场压前文再发
await evalJs(
  `__yanState().profiles[0].contextWindow = 0; (w => { document.querySelector("#newChat").click(); __yanState().settings.pendingWorkdir = w; })(__yanState().settings.pendingWorkdir); true`
);
await sleep(400);
await run("LH-SEED 起个头");
await stuff(2, 9000, "h");
const head = await askHere("LONGHEAD 再问一句");
s = await stats();
check("without a window, the overflow was met once", s.overflows.LONGHEAD === 1, JSON.stringify(s.overflows));
check(
  "the earlier talk was folded into a summary and the question answered",
  head.status === "complete" && /LONGHEAD ok|summary:yes/.test(head.reply),
  JSON.stringify(head)
);
check("the summary divider sits right before this question", head.roles.endsWith("context,user,assistant"), head.roles);
// 填了窗口（20k）：送出前估到七成半就先压前文，不撞「放不下」
await evalJs(`__yanState().profiles[0].contextWindow = 20000; true`);
await stuff(2, 4500, "w");
const win = await askHere("LHWIN 又问一句");
s = await stats();
check(
  "with a window, the earlier talk was folded before sending",
  !s.overflows.LHWIN && win.status === "complete" && /LHWIN ok|summary:yes/.test(win.reply),
  JSON.stringify({ win, o: s.overflows })
);
check(
  "a second divider, again right before the question",
  win.roles.split(",").filter(r => r === "context").length === 2 && win.roles.endsWith("context,user,assistant"),
  win.roles
);
close();
