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
  // 笔记落在它发生的那一刻：此前的话在它前面，此后的话在它后面
  assert.deepEqual(
    parts.map(entry => (text(entry).includes(NOTE) ? "note" : entry.role)),
    ["assistant", "note", "user", "assistant"]
  );
  assert.equal(text(parts[0]), before);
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
