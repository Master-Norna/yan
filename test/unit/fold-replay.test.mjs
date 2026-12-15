// 撮要（fold）写下的工作笔记，重装这一答时也要回来：续写、下一问、压缩转写都经 answerForApi / historyForApi 重建，
// 笔记只活在当场那份 history 里的话，长活「压缩之后还能接着做」在重装时就断了（模型不知道被压掉的几十轮做过什么）。
// 两种来路同形：模型自己调的（step.note 由工具写）与言替它撮的（keepInWindow 的 foldMark 之后填 note），都记在同一步上。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { load } from "./harness.mjs";

const f = load(["answerParts", "answerForApi", "resumeForApi", "historyForApi", "stepsDigest", "foldMark", "TOOLS", "PROMPTS"]);
{
  const win = { YAN_PROMPTS: {} };
  const req = createRequire(import.meta.url);
  for (const file of ["assistant.js", "tools.js"]) new Function("window", readFileSync(req.resolve(`../../prompts/${file}`), "utf8"))(win);
  Object.assign(f.PROMPTS, win.YAN_PROMPTS);
}
const text = entry =>
  typeof entry?.content === "string" ? entry.content : (entry?.content || []).map(part => part?.text || "").join("\n");
const carries = (entries, note) => entries.some(entry => text(entry).includes(note));

const NOTE = "已查明：keyed 只合那几张表；改过 src/01-store/20-config.js；下一步补 dutyImage。";

test("模型自己撮的笔记：answerForApi、续写、下一问三处都带着它", async () => {
  const before = "先查了一遍。";
  const answer = {
    id: "a1",
    role: "assistant",
    timestamp: "",
    content: `${before}\n\n查完了，接着改。`,
    steps: [
      { id: "s1", name: "run_command", arguments: "{}", status: "done", title: "rg keyed", result: "…", at: 0 },
      {
        id: "f1",
        name: "fold",
        arguments: "{}",
        status: "done",
        note: NOTE,
        at: before.length,
        fold: { steps: 3, from: 5200, to: NOTE.length }
      }
    ]
  };
  const parts = await f.answerForApi(answer, 24000);
  assert.ok(carries(parts, NOTE), "answerForApi 里没有笔记原文");
  // 笔记之后仍有一句请它接着做，与当场递进去的同一个写法（见 60-context.js 的 noteMessages）
  const at = parts.findIndex(entry => text(entry).includes(NOTE));
  assert.equal(parts[at].role, "assistant");
  assert.match(text(parts[at]), /^［工作笔记］/);
  assert.equal(parts[at + 1]?.role, "user");
  assert.match(text(parts[at + 1]), /接着做/);
  // 笔记替换了它之前那一段：被撮掉的正文不再重装一遍，否则长活越续越长
  assert.deepEqual(
    parts.map(entry => (text(entry).includes(NOTE) ? "note" : entry.role)),
    ["note", "user", "assistant"]
  );
  assert.ok(!text(parts[0]).includes(before), "被笔记替换掉的正文不该再带一遍");
  assert.equal(text(parts.at(-1)), "查完了，接着改。");

  const resumed = await f.resumeForApi(answer, 24000);
  assert.ok(carries(resumed, NOTE), "续写时丢了笔记");
  assert.match(text(resumed.at(-1)), /上一条回复在此中断/);

  const history = await f.historyForApi(
    [
      { id: "u1", role: "user", content: "把这些合并修一修", timestamp: "" },
      answer,
      { id: "u2", role: "user", content: "接着来", timestamp: "" }
    ],
    "u2",
    24000
  );
  assert.ok(carries(history, NOTE), "下一问时丢了笔记");
  assert.ok(history.findIndex(entry => text(entry).includes(NOTE)) < history.length - 1, "笔记应排在下一问之前");
});

test("言替它撮的笔记（keepInWindow 那条路）：同一份重装也回得来", async () => {
  const answer = { id: "a2", role: "assistant", content: "答到一半。", timestamp: "", steps: [] };
  // keepInWindow 的写法：先记一步（running），撮成了再补上正文与字数
  const mark = f.foldMark(answer, { steps: 4, from: 9000 });
  const auto = "自动撮的笔记：走通了三个文件，arel 单测 1684 过。";
  Object.assign(mark, { status: "done", note: auto, fold: { ...mark.fold, to: auto.length } });
  answer.content += "\n\n后来的话。";

  assert.ok(carries(await f.answerForApi(answer, 24000), auto), "自动撮的笔记重装时丢了");
  // 笔记替掉的那一段也不再回来
  const autoParts = await f.answerForApi(answer, 24000);
  assert.ok(!autoParts.some(entry => text(entry).includes("答到一半")), "被自动撮要替掉的正文不该再带一遍");
  assert.ok(
    autoParts.some(entry => text(entry).includes("后来的话")),
    "笔记之后的正文要留着"
  );
  assert.ok(carries(await f.resumeForApi(answer, 24000), auto), "续写时丢了自动撮的笔记");
  assert.ok(carries(await f.historyForApi([answer, { id: "u", role: "user", content: "继续", timestamp: "" }], "u", 24000), auto));

  // 笔记不进每问都变的行迹摘要：放进去前文中间就改了一处，提示缓存每问都断
  assert.ok(!f.stepsDigest(answer).includes(auto), "笔记不该进行迹摘要");
  assert.equal(f.TOOLS.get("fold").digest, undefined);
});

test("压前文那一步（head: true）没有笔记，不重放；没撮成的也不重放", async () => {
  const answer = { id: "a3", role: "assistant", content: "答。", timestamp: "", steps: [] };
  const headMark = f.foldMark(answer, { head: true });
  headMark.status = "done";
  assert.deepEqual(await f.answerForApi(answer, 24000), [{ role: "assistant", content: "答。" }]);

  const failed = {
    id: "a4",
    role: "assistant",
    content: "答。",
    timestamp: "",
    steps: [{ id: "f", name: "fold", arguments: "{}", status: "error", at: 0 }]
  };
  assert.deepEqual(await f.answerForApi(failed, 24000), [{ role: "assistant", content: "答。" }]);
});

// 报告 13：长活多次撮要后续写，当场后一份笔记替掉前一份，重装却把每份笔记与每段原文都带回来。
// foldByModel 记下这次替掉的步骤与接回正文的位置，answerParts 照那次替代的范围放。
test("连着几次撮要：只剩最后一份笔记，被它盖掉的正文与旧笔记不再回来", async () => {
  const g = load(["foldByModel", "answerForApi"]);
  const answer = {
    id: "a5",
    role: "assistant",
    content: "甲",
    timestamp: "",
    steps: [{ id: "t1", name: "run_command", arguments: "{}", status: "done", at: 1 }]
  };
  const history = [
    { role: "user", content: "问" },
    { role: "assistant", content: "甲", tool_calls: [{ id: "t1", type: "function", function: { name: "run_command", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "t1", content: "结果一" },
    { role: "assistant", content: "乙", tool_calls: [{ id: "f1", type: "function", function: { name: "fold", arguments: "{}" } }] }
  ];
  answer.steps.push({ id: "f1", name: "fold", arguments: "{}", status: "done", note: "第一份笔记", at: 2 });
  g.foldByModel(history, { head: 1 }, [answer.steps[1]], answer);
  assert.equal(history.length, 3, "第一次撮要后：问、笔记、请接着做");
  // 接着写一段，再撮一次：这一次连第一次的笔记一起替掉
  answer.content = "甲乙丙";
  history.push({
    role: "assistant",
    content: "丙",
    tool_calls: [{ id: "f2", type: "function", function: { name: "fold", arguments: "{}" } }]
  });
  answer.steps.push({ id: "f2", name: "fold", arguments: "{}", status: "done", note: "第二份笔记", at: 3 });
  g.foldByModel(history, { head: 1 }, [answer.steps[2]], answer);
  const parts = await g.answerForApi(answer, 24000),
    all = parts.map(text).join("\n");
  assert.match(all, /第二份笔记/);
  assert.ok(!all.includes("第一份笔记"), "被后一份笔记替掉的旧笔记不该重装");
  assert.ok(!all.includes("甲") && !all.includes("乙") && !all.includes("丙"), "被替掉的正文不该重装");
  assert.deepEqual(
    parts.map(part => part.role),
    ["assistant", "user"]
  );
  // 笔记之后又递进来的补言要留着：它没被那次撮要盖住
  answer.content = "甲乙丙丁";
  answer.steps.push({ id: "n2", name: "user_note", arguments: "{}", status: "done", note: "换一条路", at: 4 });
  const later = (await g.answerForApi(answer, 24000)).map(text).join("\n");
  assert.match(later, /换一条路/);
  assert.match(later, /丁/);
});

// 报告 01：撮要盖住的补言与回报，重装时不该再当新话递一次。covered 记的是工具调用与旧笔记的 id，
// 补言在 history 里是普通一条用户消息、没有 tool_call id，`dropped` 只按 covered 判就把它漏了过去：
// 笔记之后又递一遍「不用了，我来」，模型会把早已执行完的旧话当成这一问的吩咐。
test("撮要之前递上的补言被盖住：重装不再递第二遍，撮要之后递上的照旧留着", async () => {
  const answer = {
    id: "a6",
    role: "assistant",
    content: "先查了一遍。改好了。",
    timestamp: "",
    steps: [
      { id: "n1", name: "user_note", arguments: "{}", status: "done", note: "不用了，我来", at: 3 },
      {
        id: "f1",
        name: "fold",
        arguments: "{}",
        status: "done",
        note: NOTE,
        at: 6,
        // keepInWindow 在这段区域里没有工具调用时的样子：covered 只有先前笔记，补言的 id 不在里面
        fold: { steps: 0, from: 4200, to: NOTE.length, until: 6, covered: [] }
      },
      { id: "n2", name: "user_note", arguments: "{}", status: "done", note: "改走另一条路", at: 10 }
    ]
  };
  const parts = await f.answerForApi(answer, 24000),
    all = parts.map(text).join("\n");
  assert.match(all, /工作笔记/);
  assert.ok(!all.includes("不用了，我来"), `被笔记盖住的补言不该再递一遍，实际是：${all}`);
  assert.match(all, /改好了/);
  assert.match(all, /改走另一条路/, "撮要之后才递上的补言要留着");
  assert.ok(all.indexOf("工作笔记") < all.indexOf("改走另一条路"), all);
});

// 报告 01 复审：补言与撮要可能落在同一处正文偏移上——模型刚收到补言就调 fold，中间没再写正文。
// 只按「偏移小于边界」判，会把撮要之前那句也留下：它已经写进笔记，再递一次就成了新的吩咐。
// 同一偏移上按落定次序分先后：先于撮要的退场，之后递上的照旧留着
test("同一处偏移上先递的补言随撮要退场，后递的留着", async () => {
  const answer = {
    id: "a7",
    role: "assistant",
    content: "先查了一遍。",
    timestamp: "",
    steps: [
      { id: "n1", name: "user_note", arguments: "{}", status: "done", note: "不用了，我来", at: 6, atSeq: 1 },
      {
        id: "f1",
        name: "fold",
        arguments: "{}",
        status: "done",
        note: NOTE,
        at: 6,
        atSeq: 2,
        // 早先存档里的形状：covered 只有工具调用与旧笔记，补言不在里面
        fold: { steps: 0, from: 4200, to: NOTE.length, until: 6, covered: [] }
      },
      { id: "n2", name: "user_note", arguments: "{}", status: "done", note: "改走另一条路", at: 6, atSeq: 3 }
    ]
  };
  const all = (await f.answerForApi(answer, 24000)).map(text).join("\n");
  assert.ok(!all.includes("不用了，我来"), `同一偏移上先递的补言已写进笔记，不该再递一次：${all}`);
  assert.match(all, /改走另一条路/, "撮要之后才递上的补言要留着");
  assert.ok(all.indexOf("工作笔记") < all.indexOf("改走另一条路"), all);
});

// 旧存盘的 atSeq 可能显式写成 null：Number(null) 是 0，若照「能转数字就用」判覆盖，
// 这一步会被当成最先落定的、误随撮要退场。缺失与显式空值都算没写，与排序同一口径
test("显式 null 的 atSeq 不冒充 0：同一偏移上后落定的补言照旧留着", async () => {
  const answer = {
    id: "a9",
    role: "assistant",
    content: "先查了一遍。",
    timestamp: "",
    steps: [
      { id: "t1", name: "run_command", arguments: "{}", status: "done", at: 6, atSeq: 3 },
      {
        id: "f1",
        name: "fold",
        arguments: "{}",
        status: "done",
        note: NOTE,
        at: 6,
        atSeq: 1,
        fold: { steps: 0, from: 4200, to: NOTE.length, until: 6, covered: [], exactCoverage: false }
      },
      { id: "n1", name: "user_note", arguments: "{}", status: "done", note: "后落定的补言", at: 6, atSeq: null }
    ]
  };
  const all = (await f.answerForApi(answer, 24000)).map(text).join("\n");
  assert.match(all, /后落定的补言/, `按数组下标它后于撮要落定，不该被盖掉：${all}`);
  assert.ok(all.indexOf(NOTE) < all.indexOf("后落定的补言"), all);
});

// 同一件事的另一半：新拍的撮要按落定次序把盖住的步骤记进 covered，将来偏移口径再变也认得出是哪几步
test("撮要时按落定次序记下被盖住的步骤", () => {
  const g = load(["foldByModel"]);
  const answer = { id: "a8", role: "assistant", content: "先查了一遍。", timestamp: "", steps: [] };
  const history = [
    { role: "user", content: "问" },
    {
      role: "assistant",
      content: "先查了一遍。",
      tool_calls: [{ id: "f1", type: "function", function: { name: "fold", arguments: "{}" } }]
    }
  ];
  // 补言与撮要同一处偏移：补言先落定
  answer.steps.push({ id: "n1", name: "user_note", arguments: "{}", status: "done", note: "不用了，我来", at: 6, atSeq: 1 });
  answer.steps.push({ id: "f1", name: "fold", arguments: "{}", status: "done", note: "笔记", at: 6, atSeq: 2 });
  g.foldByModel(history, { head: 1 }, [answer.steps[1]], answer);
  const covered = answer.steps[1].fold.covered || [];
  assert.ok(covered.includes("n1"), `撮要盖住了先递的补言，covered 该记下它：${JSON.stringify(covered)}`);
  assert.ok(!covered.includes("f1"), "撮要自己不算被它盖住的步骤");
});

test("自动撮要边界：保留轮与同坐标后续补言不被迟写的笔记盖掉", async () => {
  const g = load(["coveredBefore"]);
  const note = (id, value, atSeq) => ({ id, name: "user_note", status: "done", note: value, at: 1, atSeq });
  const before = note("n1", "较早补言", 1),
    firstKept = { id: "t1", name: "run_command", status: "done", at: 1, atSeq: 2 },
    after = note("n2", "保留段补言", 3),
    mark = { id: "f1", name: "fold", status: "done", note: NOTE, at: 1, atSeq: 4 };
  const answer = { content: "甲", steps: [before, firstKept, after, mark] };
  const covered = g.coveredBefore(answer.steps, mark, 1, firstKept);
  assert.deepEqual(covered, ["n1"]);
  mark.fold = { until: 1, covered, exactCoverage: true };
  const all = (await f.answerForApi(answer, 24000)).map(text).join("\n");
  assert.ok(!all.includes("较早补言"));
  assert.match(all, /保留段补言/);
  assert.ok(all.indexOf(NOTE) < all.indexOf("保留段补言"));
});

test("模型撮要：同批尚未见到的工具结果不记进 covered", () => {
  const g = load(["foldByModel"]);
  const fold = { id: "f1", name: "fold", status: "done", note: NOTE, at: 1, atSeq: 3 },
    other = { id: "t1", name: "read_file", status: "done", at: 1, atSeq: 2 },
    answer = { content: "甲", steps: [other, fold] },
    history = [
      { role: "user", content: "问" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: other.id, function: { name: other.name, arguments: "{}" } },
          { id: fold.id, function: { name: fold.name, arguments: "{}" } }
        ]
      },
      { role: "tool", tool_call_id: other.id, content: "同批结果" }
    ];
  g.foldByModel(history, { head: 1 }, answer.steps, answer);
  assert.deepEqual(fold.fold.covered, []);
  assert.equal(history.at(-1).content, "同批结果");
});
