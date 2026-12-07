// 审查（设置 → 专司）：审而后行里规则标疑的那一步交另配的审查模型判——准了照做（宽沙箱会拦的指令也跑），驳了理由回给主模型、不请示；
// 没开审查照旧按规则回绝；审查连不上不执行标疑步骤
import { existsSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { connect, check, usageOf, sleep, PAGE, TMP } from "./lib.mjs";

const WORK = `${TMP}/review-duty`.split("/").join(process.platform === "win32" ? "\\" : "/");
rmSync(`${TMP}/review-duty`, { recursive: true, force: true });
const asks = async () => (await fetch("http://127.0.0.1:8798/review-asks")).json();
const { send, evalJs, waitFor, close } = await connect();
const duty = on => ({ on, api: "openai", baseUrl: "http://127.0.0.1:8798/v1", apiKey: "k", model: "reviewer", modelList: [] });
await send("Page.navigate", { url: PAGE + "preview.html" });
await sleep(500);
await evalJs(
  `localStorage.setItem("yan-chat-v1", JSON.stringify({ version: 6, settings: { name: "测", theme: "light", inkMotion: "off", activeProfileId: "p1", autoTitle: false, sandbox: true, pendingWorkdir: ${JSON.stringify(WORK)}, commandPolicyDefault: "review", dutyReview: ${JSON.stringify(duty(true))} }, profiles: [{ id: "p1", name: "假模型", model: "fake", baseUrl: "http://127.0.0.1:8798/v1", apiKey: "k", quota: "", usedTokens: 0 }], conversations: [], memory: { enabled: true, items: [] }, drafts: {} })); true`
);
await send("Page.navigate", { url: PAGE });
await sleep(900);
await asks();

// 等本次新开的那篇对话答完：页面上残留的上一段消息会让按 DOM 等的条件提前成立，故看状态
const ask = async (text = "REVIEW-DUTY") => {
  const before = await evalJs(`__yanState().conversations.length`);
  await evalJs(
    `document.querySelector("#welcomeInput").value = ${JSON.stringify(text)}; document.querySelector("#welcomeInput").dispatchEvent(new Event("input")); document.querySelector("#welcome .send-trigger").click(); true`
  );
  await waitFor(
    `__yanState().conversations.length > ${before} && (m => m?.role === "assistant" && m.status === "complete")(__yanState().conversations[0].messages.at(-1))`,
    30000
  );
  return evalJs(
    `(c => ({ steps: (c.messages.at(-1).steps || []).map(s => ({ name: s.name, status: s.status, result: s.result, reviewed: s.reviewed || null })), reply: c.messages.at(-1).content }))(__yanState().conversations[0])`
  );
};
const fresh = async () => {
  await evalJs(
    `(w => { document.querySelector("#newChat").click(); __yanState().settings.pendingWorkdir = w; })(__yanState().settings.pendingWorkdir); true`
  );
  await sleep(400);
};

// 一、开着审查
let state = await ask();
check(
  "宽沙箱会拦的指令：审查准了，照跑、行迹上标审准",
  state.steps[0]?.name === "run_command" &&
    state.steps[0].status === "done" &&
    state.steps[0].reviewed?.ok === true &&
    /审准/.test(state.steps[0].result || "") &&
    existsSync(`${TMP}/review-duty/duty-ok.txt`),
  JSON.stringify(state.steps[0])
);
const pushStep = state.steps[1];
check(
  "往外发的指令（git push）：审查驳了，没推，理由回给主模型",
  pushStep?.name === "run_command" && pushStep.reviewed?.ok === false && pushStep.result === "审查未准" && /审查未准/.test(state.reply),
  JSON.stringify({ step: pushStep, reply: state.reply.slice(0, 300) })
);
const fetchStep = state.steps[2];
check(
  "网址带长串参数的外发：审查驳了，没翻，理由回给主模型",
  fetchStep?.name === "fetch_page" &&
    fetchStep.reviewed?.ok === false &&
    fetchStep.result === "审查未准" &&
    /审查未准：用户没让把这串参数发出去/.test(state.reply),
  JSON.stringify({ step: fetchStep, reply: state.reply })
);
check("没弹请示条", await evalJs(`document.querySelector("#approvalBar").classList.contains("hidden")`));
const log = await asks();
check(
  "两步判：准的一问即了；疑的再问一回要理由",
  JSON.stringify(log) ===
    JSON.stringify([
      { quick: true, tool: "run_command" },
      { quick: true, tool: "run_command" },
      { quick: false, tool: "run_command" },
      { quick: true, tool: "fetch_page" },
      { quick: false, tool: "fetch_page" }
    ]),
  JSON.stringify(log)
);

// 一之二、审查也不放行的（藏字）：不去问审查，照规则回绝
await fresh();
state = await ask("REVIEW-HARD");
check(
  "藏字的指令：不交审查，照规则回绝",
  state.steps[0]?.status === "error" &&
    !state.steps[0].reviewed &&
    /编码或拼接/.test(state.reply) &&
    !existsSync(`${TMP}/review-duty/hard.txt`),
  JSON.stringify({ step: state.steps[0], reply: state.reply.slice(0, 200) })
);
check("藏字的指令：审查员一问也没收到", (await asks()).length === 0);

// 二、关着审查：照旧按规则回绝，审查员一问也没收到
await evalJs(`__yanState().settings.dutyReview.on = false; true`);
await fresh();
state = await ask();
check(
  "没开审查：宽沙箱照旧回绝那条指令",
  state.steps[0]?.status === "error" && /沙箱拒绝/.test(JSON.stringify(state.reply)) && !state.steps[0].reviewed,
  JSON.stringify({ step: state.steps[0], reply: state.reply.slice(0, 200) })
);
check("没开审查：审查员一问也没收到", (await asks()).length === 0);

// 三、审查连不上：不执行标疑步骤
await evalJs(`Object.assign(__yanState().settings.dutyReview, { on: true, baseUrl: "http://127.0.0.1:9/v1" }); true`);
await fresh();
state = await ask();
check(
  "审查连不上：标疑的指令与外发均不执行（不标审）",
  state.steps[0]?.status === "error" && state.steps[1]?.status === "error" && !state.steps[0].reviewed && !state.steps[1].reviewed,
  JSON.stringify({ steps: state.steps, reply: state.reply.slice(0, 200) })
);
// 四、单纯越界是新增的可选审查；规则允许的事在无裁决时仍能做。
const OUT = path.join(TMP, "review-outside");
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
writeFileSync(path.join(OUT, "input.txt"), "readable");
for (const mode of ["unavailable", "off", "ok", "deny", "folder", "unboxed"]) {
  await fresh();
  await evalJs(`(() => {
    const s = __yanState().settings;
    Object.assign(s.dutyReview, ${JSON.stringify(duty(mode !== "off"))});
    if (${mode === "unavailable"}) s.dutyReview.baseUrl = "http://127.0.0.1:9/v1";
    s.toolReach = ${JSON.stringify(mode === "folder" ? "inside" : "all")};
    s.sandbox = ${mode !== "unboxed"};
  })()`);
  await asks();
  state = await ask(`REVIEW-OUTSIDE-${mode} ${OUT}`);
  const [read, copy, command, file, download] = state.steps,
    expected = mode === "deny" || mode === "folder" ? "error" : "done",
    writeOK = expected === "done";
  check(
    `${mode}：只读目录外以及从外复制进来不送审`,
    read?.status === "done" &&
      !read.reviewed &&
      copy?.status === "done" &&
      !copy.reviewed &&
      existsSync(path.join(WORK, `copy-${mode}.txt`)),
    JSON.stringify(state.steps)
  );
  check(
    `${mode}：文件工具与下载遵从目录范围和审查结果`,
    [file, download].every(step => step?.status === expected) &&
      ["file", "download"].every(kind => existsSync(path.join(OUT, `${mode}-${kind}.txt`)) === writeOK),
    JSON.stringify(state.steps)
  );
  check(
    `${mode}：指令写入遵从审查结果，不受文件范围设置限制`,
    command?.status === (mode === "deny" ? "error" : "done") && existsSync(path.join(OUT, `${mode}-cmd.txt`)) === (mode !== "deny"),
    JSON.stringify(state.steps)
  );
  const marks = [command, file, download].map(step => step?.result || "");
  if (mode === "unavailable" || mode === "off")
    check(
      `${mode}：回退如实写进行迹，不标审准`,
      marks.every(mark => /目录外改动/.test(mark) && !/审准/.test(mark)),
      JSON.stringify(marks)
    );
  if (mode === "ok")
    check(
      "三种目录外改动均审准",
      [command, file, download].every(step => step?.reviewed?.ok),
      JSON.stringify(state.steps)
    );
  const count = mode === "ok" ? 3 : mode === "deny" ? 6 : mode === "folder" ? 1 : 0;
  check(`${mode}：只有对应步骤交审查专司`, (await asks()).length === count);
}
const used = await usageOf("review");
check("审查花的墨记进用量簿的「审查」", used > 0, String(used));
await close();
