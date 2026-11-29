import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { createRequire } from "node:module";

const createSkills = createRequire(import.meta.url)("../../server/skills.js");
async function call(route, body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  let status, data;
  await route(req, {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    writeHead(code) { status = code; this.headersSent = true; },
    end(text) { data = JSON.parse(text); this.writableEnded = true; }
  });
  return { status, data };
}

test("同名技能并发新建只有一份成功", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-skill-write-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const save = createSkills({ skillsHome: () => home }).routes["POST /api/skills/save"];
  const results = await Promise.all([call(save, { name: "demo", body: "one" }), call(save, { name: "demo", body: "two" })]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 400]);
  assert.match(fs.readFileSync(path.join(home, "demo", "SKILL.md"), "utf8"), /one|two/);
});
