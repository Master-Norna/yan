import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./harness.mjs";

const prompts = {};
new Function("window", readFileSync(new URL("../../prompts/work.js", import.meta.url), "utf8"))({ YAN_PROMPTS: prompts });

test("沙箱提示按对话档位说明文件范围，宽档不吞掉目录内设置", () => {
  const f = load(["workVars", `setup: (work, settings) => { PROMPTS.work = work; Object.assign(store.settings, settings); }`]);
  // 默认档位故意固定为问而后行，提示须看当前对话，不能拿设置页的默认档位来套。
  for (const sandbox of [true, false])
    for (const toolReach of ["inside", "anywhere"]) {
      f.setup(prompts.work, { sandbox, toolReach, commandPolicyDefault: "ask" });
      for (const commandPolicy of ["ask", "review", "auto"]) {
        const { reach } = f.workVars({ id: "work", workdir: "/work", commandPolicy });
        const { reachInside, reachAnywhere, reachSandbox, reachSandboxLoose } = prompts.work;
        const range = toolReach === "inside" ? reachInside : reachAnywhere;
        const expected = !sandbox ? range : commandPolicy === "ask" ? reachSandbox : `${range} ${reachSandboxLoose}`;
        assert.equal(reach, expected, `${sandbox} / ${toolReach} / ${commandPolicy}`);
      }
    }
});
