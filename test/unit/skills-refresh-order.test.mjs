import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("同一存储根的旧技能目录回话不能盖掉新目录", async () => {
  const f = load([
    "refreshSkills",
    "skillList",
    `setup: pending => { bridge = () => new Promise(resolve => pending.push(resolve)); }`
  ]);
  const pending = [];
  f.setup(pending);
  const old = f.refreshSkills(),
    fresh = f.refreshSkills();
  pending[1]({ home: "skills", skills: [{ name: "new" }] });
  await fresh;
  pending[0]({ home: "skills", skills: [{ name: "old" }] });
  await old;
  assert.deepEqual(f.skillList().map(skill => skill.name), ["new"]);
});
