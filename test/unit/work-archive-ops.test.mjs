import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const createArchive = require("../../server/work/archive.js");
const createWork = require("../../server/work/index.js");

async function callRoute(route, body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  let status, data;
  const res = Object.assign(new EventEmitter(), {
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
  await route(req, res);
  return { status, data };
}

test("工作区模式支持点文件与精确建夹，不破坏卷宗剥点规则", async () => {
  const parent = path.resolve("test/.tmp");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "work-ops-"));
  const archive = createArchive({ archiveHome: () => root });
  const work = createWork({ archiveHome: () => root, workHome: () => root, toolEnv: env => env });
  try {
    fs.writeFileSync(path.join(root, "plain.txt"), "hi");
    const keepArchiveStrip = await callRoute(archive["POST /api/archive/move"], {
      root,
      path: "plain.txt",
      name: ".env"
    });
    assert.equal(keepArchiveStrip.status, 200);
    assert.equal(path.basename(keepArchiveStrip.data.path), "env");

    const dotRename = await callRoute(archive["POST /api/archive/move"], {
      root,
      path: "env",
      name: ".gitignore",
      workspace: true
    });
    assert.equal(dotRename.status, 200);
    assert.equal(path.basename(dotRename.data.path), ".gitignore");
    assert.ok(fs.existsSync(path.join(root, ".gitignore")));

    const badDot = await callRoute(archive["POST /api/archive/move"], {
      root,
      path: ".gitignore",
      name: "..",
      workspace: true
    });
    assert.equal(badDot.status, 400);

    const mkDotDir = await callRoute(archive["POST /api/archive/mkdir"], {
      root,
      name: ".github",
      workspace: true,
      exact: true
    });
    assert.equal(mkDotDir.status, 200);
    assert.ok(fs.statSync(path.join(root, ".github")).isDirectory());

    const dupExactDir = await callRoute(archive["POST /api/archive/mkdir"], {
      root,
      name: ".github",
      workspace: true,
      exact: true
    });
    assert.equal(dupExactDir.status, 400);
    assert.match(dupExactDir.data.error, /已有/);

    const createNew = await callRoute(work.routes["POST /api/work/write"], {
      workdir: root,
      path: ".env.test",
      content: "",
      create: true
    });
    assert.equal(createNew.status, 200, JSON.stringify(createNew.data));
    assert.equal(fs.readFileSync(path.join(root, ".env.test"), "utf8"), "");

    fs.writeFileSync(path.join(root, ".env.test"), "kept");
    const createDup = await callRoute(work.routes["POST /api/work/write"], {
      workdir: root,
      path: ".env.test",
      content: "",
      create: true
    });
    assert.equal(createDup.status, 400);
    assert.match(createDup.data.error, /已存在/);
    assert.equal(fs.readFileSync(path.join(root, ".env.test"), "utf8"), "kept");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
