import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const createSkills = createRequire(import.meta.url)("../../server/skills.js");

test("技能校验器和桥接共用头部解析，校验器离开仓库亦能运行", t => {
  const { parseSkill } = createSkills({ skillsHome: () => "" });
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "yan-skill-parser-")),
    scripts = path.join(temp, "scripts"),
    skill = path.join(temp, "demo");
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  fs.mkdirSync(scripts);
  fs.mkdirSync(skill);
  for (const name of ["check-skill.mjs", "frontmatter.cjs"]) {
    const source = fileURLToPath(new URL(`../../skills/skill-creator/scripts/${name}`, import.meta.url));
    fs.copyFileSync(source, path.join(scripts, name));
  }
  const text = "---\nname: 'demo' # note\ndescription: \"one # two\" # comment\ndisable-model-invocation: true # note\n---\nx";
  fs.writeFileSync(path.join(skill, "SKILL.md"), text);
  assert.deepEqual(parseSkill(text).meta, { name: "demo", description: "one # two", "disable-model-invocation": "true" });
  const result = spawnSync(process.execPath, [path.join(scripts, "check-skill.mjs"), skill], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /技能「demo」/);
  assert.doesNotMatch(result.stdout, /应写 true 或 false/);
  assert.equal(parseSkill("---\nname: demo\ndescription: > # note\n  one\n  two\n---\nx").meta.description, "one two");
  assert.equal(parseSkill("---\nname: 'it''s'\n---\nx").meta.name, "it's");
});
