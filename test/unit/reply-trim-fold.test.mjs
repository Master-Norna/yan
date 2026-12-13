// 报告 09：收尾裁掉正文开头的空行时，步骤记的偏移一起回移，撮要的接回点（fold.until）却没动。
// 重装时 base 比真实边界晚 lead 个字符，笔记接回正文处被啃掉这几个字（可能切在词中间）。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const f = load(["trimReply", "answerForApi"]);
const text = entry =>
  typeof entry?.content === "string" ? entry.content : (entry?.content || []).map(part => part?.text || "").join("\n");

test("首块以空行起笔：裁掉几行之后，撮要的接回点一起回移", async () => {
  const answer = {
    id: "a1",
    role: "assistant",
    content: "\n\n先查。改好了。",
    timestamp: "",
    steps: [
      {
        id: "f1",
        name: "fold",
        arguments: "{}",
        status: "done",
        note: "笔记",
        at: 5,
        fold: { steps: 0, from: 200, to: 2, until: 5 }
      }
    ]
  };
  assert.equal(f.trimReply(answer), 2);
  assert.equal(answer.content, "先查。改好了。");
  assert.equal(answer.steps[0].at, 3, "步骤偏移跟着回移");
  assert.equal(answer.steps[0].fold.until, 3, "撮要的接回点也要跟着回移");
  const all = (await f.answerForApi(answer, 24000)).map(text).join("\n");
  assert.match(all, /笔记/);
  assert.match(all, /改好了/, `笔记之后的正文不该被啃掉，实际是：${all}`);
  assert.ok(!all.includes("先查"), "被笔记替掉的正文仍不该重装");
});
