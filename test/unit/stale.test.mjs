// 桥接的「改过没改过」判断（server/stale.js）：这一项只为提示页面重启，
// 读不出的目录与 stat 不到的文件一律跳过——一次瞬时错误不该让 /api/bootstrap 整个 500
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const { bridgeStale } = createRequire(import.meta.url)("../../server/stale.js");

// 文件 mtime 钉在十分钟前：NTFS 的 mtime 带亚毫秒，拿 Date.now() 当界会因为零点几毫秒翻面
const OLD = new Date(Date.now() - 600_000);
const beforeOld = OLD.getTime() - 1000;

function tempTree(files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yan-stale-"));
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    fs.utimesSync(target, OLD, OLD);
  }
  return root;
}

test("目录里没有新改动就当没过期", () => {
  const root = tempTree({ "server/a.js": "a", "server/work/b.js": "b" });
  try {
    assert.equal(bridgeStale({ dir: path.join(root, "server"), startedAt: Date.now() }), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("目录里有比启动时刻新的文件就算过期", () => {
  const root = tempTree({ "server/a.js": "a", "server/work/b.js": "b" });
  try {
    assert.equal(bridgeStale({ dir: path.join(root, "server"), startedAt: beforeOld }), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("起点目录读不出来时跳过，不抛", () => {
  const root = tempTree({});
  try {
    assert.equal(bridgeStale({ dir: path.join(root, "没有这一层"), startedAt: beforeOld }), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("单个文件 stat 不到时跳过，其余照常判", () => {
  const root = tempTree({ "server/a.js": "a" });
  try {
    const gone = path.join(root, "server", "刚被删掉.js");
    assert.equal(bridgeStale({ file: gone, dir: path.join(root, "server"), startedAt: Date.now() }), false);
    assert.equal(bridgeStale({ file: gone, dir: path.join(root, "server"), startedAt: beforeOld }), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("exclude 里的文件改了也不算过期", () => {
  const root = tempTree({ "server/build.js": "改过", "server/a.js": "a" });
  try {
    const build = path.join(root, "server", "build.js");
    assert.equal(bridgeStale({ dir: path.join(root, "server"), startedAt: beforeOld, exclude: [build] }), true);
    fs.rmSync(path.join(root, "server", "a.js"));
    assert.equal(bridgeStale({ dir: path.join(root, "server"), startedAt: beforeOld, exclude: [build] }), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
