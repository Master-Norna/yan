import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const createSkills = createRequire(import.meta.url)("../../server/skills.js");

test("独立技能校验器与桥接的简化头部解析同口径", () => {
  const { parseSkill } = createSkills({ skillsHome: () => "" });
  const source = readFileSync(new URL("../../skills/skill-creator/scripts/check-skill.mjs", import.meta.url), "utf8");
  const parseChecked = new Function(
    "text",
    "errors",
    source.slice(source.indexOf("const head = "), source.indexOf("const body = ")) + ";return meta;"
  );
  for (const text of [
    "---\nname: 'it''s' # note\ndescription: \"one # two\" # comment\ndisable-model-invocation: true # note\n---\nx",
    "---\r\nname: demo\r\ndescription: > # note\r\n  one\r\n  two\r\n---\r\nx",
    '---\nname: demo\ndescription: "a \\"quoted\\" word"\n---\nx'
  ])
    assert.deepEqual(parseChecked(text, []), parseSkill(text).meta);
  assert.equal(parseSkill("---\nname: demo\ndisable-model-invocation: true # note\n---\nx").meta["disable-model-invocation"], "true");
});
