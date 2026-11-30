import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { createRequire } from "node:module";

const createSkills = createRequire(import.meta.url)("../../server/skills.js");

test("翻技能参考不枚举其它技能的附件目录", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-skill-scan-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const first = path.join(home, "one"),
    second = path.join(home, "two"),
    assets = path.join(second, "assets");
  fs.mkdirSync(first);
  fs.mkdirSync(assets, { recursive: true });
  fs.writeFileSync(path.join(first, "SKILL.md"), "one");
  fs.writeFileSync(path.join(first, "ref.md"), "reference");
  fs.writeFileSync(path.join(second, "SKILL.md"), "two");
  const readdir = fs.promises.readdir;
  t.mock.method(fs.promises, "readdir", (...args) => {
    assert.notEqual(args[0], assets, "不必扫描另一份技能的附属目录");
    return readdir(...args);
  });
  const req = Readable.from([Buffer.from(JSON.stringify({ dir: first, path: "ref.md" }))]);
  let status, data;
  const read = createSkills({ skillsHome: () => home }).routes["POST /api/skills/read"];
  await read(req, {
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
  assert.equal(status, 200);
  assert.equal(data.text, "reference");
  assert.equal(
    fs.promises.readdir.mock.calls.some(call => call.arguments[0] === assets),
    false
  );
});
