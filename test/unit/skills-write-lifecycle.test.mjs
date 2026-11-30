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
    writeHead(code) {
      status = code;
      this.headersSent = true;
    },
    end(text) {
      data = JSON.parse(text);
      this.writableEnded = true;
    }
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

test("自带技能复制失败不隐藏已有技能，下次重试", async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-skill-seed-")),
    home = path.join(base, "home"),
    bundled = path.join(base, "bundled");
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, "mine"), { recursive: true });
  fs.mkdirSync(path.join(bundled, "builtin"), { recursive: true });
  fs.writeFileSync(path.join(home, "mine", "SKILL.md"), "mine");
  fs.writeFileSync(path.join(bundled, "builtin", "SKILL.md"), "builtin");
  const copy = fs.promises.copyFile;
  let fail = true;
  t.mock.method(fs.promises, "copyFile", async (...args) => {
    if (fail) {
      fail = false;
      throw Error("copy failed");
    }
    return copy(...args);
  });
  const list = createSkills({ skillsHome: () => home, bundled }).routes["POST /api/skills/list"];
  const first = await call(list, {});
  assert.equal(first.status, 200);
  assert.deepEqual(
    first.data.skills.map(skill => skill.name),
    ["mine"]
  );
  assert.equal(fs.existsSync(path.join(home, "builtin")), false);
  const second = await call(list, {});
  assert.equal(second.status, 200);
  assert.deepEqual(second.data.skills.map(skill => skill.name).sort(), ["builtin", "mine"]);
});
