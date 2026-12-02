import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { createRequire } from "node:module";

const load = createRequire(import.meta.url),
  createArchive = load("../../server/work/archive.js"),
  { SCRATCH_DIR } = load("../../server/work/paths.js");

test("卷宗列表仅在 scratch 为 false 时不遍历草稿，其他字段不变", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yan-archive-list-")),
    scratchDir = path.join(root, SCRATCH_DIR),
    listed = createArchive({ archiveHome: () => root })["POST /api/archive/list"];
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dirs = ["report/nested", "report/.hidden", "report/node_modules", "empty", ".hidden", "node_modules", `${SCRATCH_DIR}/chat/sub`];
  for (const dir of dirs) fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const file of ["report/fig.png", "fig.png", ".hidden/fig.png", "node_modules/fig.png", `${SCRATCH_DIR}/chat/sub/fig.png`])
    fs.writeFileSync(path.join(root, file), "abc");
  fs.symlinkSync(path.join(root, "report"), path.join(root, "linked"), "junction");
  fs.utimesSync(path.join(root, "fig.png"), 1000, 1000);
  fs.utimesSync(path.join(root, "report"), 2000, 2000);

  let denyReport = false;
  const scanned = [],
    readdir = fs.promises.readdir;
  t.mock.method(fs.promises, "readdir", async (dir, ...args) => {
    scanned.push(dir);
    if (denyReport && dir === path.join(root, "report")) throw Object.assign(Error("denied"), { code: "EACCES" });
    return readdir(dir, ...args);
  });
  const request = async options => {
    scanned.length = 0;
    let status, result;
    await listed(Readable.from([Buffer.from(JSON.stringify({ root, ...options }))]), {
      writeHead: code => (status = code),
      end: text => (result = JSON.parse(text))
    });
    return { status, result };
  };
  const list = async options => {
    const { status, result } = await request(options);
    assert.equal(status, 200, JSON.stringify(result));
    return result;
  };

  const { scratch, ...visible } = await list({});
  assert.deepEqual(scratch, { count: 1, files: 1, bytes: 3, truncated: false });
  assert.ok(scanned.includes(scratchDir));
  assert.equal(visible.archive, root);
  const expectedEntries = ["fig.png", "node_modules/fig.png", "report/fig.png"];
  assert.deepEqual(visible.entries.map(file => file.path).sort(), expectedEntries);
  const expectedDirs = ["empty", "node_modules", "report", "report/nested", "report/node_modules"];
  assert.deepEqual(visible.dirs.map(dir => dir.path).sort(), expectedDirs);
  assert.equal(visible.truncated, false);

  const skipped = await list({ scratch: false });
  assert.deepEqual(skipped, visible, "响应只省去 scratch，不改可见项");
  assert.equal(
    scanned.some(dir => dir === scratchDir || dir.startsWith(`${scratchDir}${path.sep}`)),
    false,
    "没有下钻草稿目录"
  );
  for (const value of [true, null, 0, "false"]) assert.deepEqual(await list({ scratch: value }), { ...visible, scratch });

  const shallow = await list({ depth: 1, scratch: false });
  const expectedScanned = [root, path.join(root, "empty"), path.join(root, "node_modules"), path.join(root, "report")].sort();
  assert.deepEqual(scanned.sort(), expectedScanned, "只数直属项，不继续下钻");
  assert.deepEqual(
    shallow.dirs.map(dir => dir.path),
    ["empty", "node_modules", "report"]
  );
  assert.equal(shallow.dirs[0].files, 0);
  assert.equal(shallow.dirs[0].folders, 0);
  assert.equal(shallow.dirs[2].files, 1);
  assert.equal(shallow.dirs[2].folders, 2);
  assert.ok(shallow.dirs[0].modifiedAt);
  assert.equal(shallow.dirs[2].modifiedAt, new Date(2000000).toISOString());
  assert.deepEqual(
    shallow.entries.map(file => file.path),
    ["fig.png"]
  );
  denyReport = true;
  const unreadable = await list({ depth: 1, scratch: false });
  assert.equal(unreadable.dirs[2].files, undefined);
  assert.equal(unreadable.dirs[2].folders, undefined);
  assert.equal(unreadable.dirs[2].modifiedAt, new Date(2000000).toISOString());
  const empty = await list({ root: path.join(root, "empty"), depth: 1, scratch: false });
  assert.deepEqual([empty.dirs, empty.entries], [[], []]);
  const missing = await request({ root: path.join(root, "missing"), depth: 1, scratch: false });
  assert.equal(missing.status, 400);
  assert.match(missing.result.error, /路径不存在/);
});

test("单层列目录报告拒绝访问，卷宗全树仍可略过读不了的层", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yan-work-list-denied-")),
    route = createArchive({ archiveHome: () => root })["POST /api/archive/list"];
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  t.mock.method(fs.promises, "readdir", async () => {
    throw Object.assign(Error("denied"), { code: "EACCES" });
  });
  const list = async options => {
    let status, data;
    await route(Readable.from([Buffer.from(JSON.stringify({ scratch: false, ...options }))]), {
      writeHead: code => (status = code),
      end: body => (data = JSON.parse(body))
    });
    return { status, data };
  };
  const shallow = await list({ depth: 1 });
  assert.equal(shallow.status, 400);
  assert.match(shallow.data.error, /没有访问权限/);
  const deep = await list({});
  assert.equal(deep.status, 200);
  assert.deepEqual([deep.data.dirs, deep.data.entries], [[], []]);
});

async function statRequest(route, body) {
  let status, data;
  await route(Readable.from([Buffer.from(JSON.stringify(body))]), {
    writeHead: code => (status = code),
    end: text => (data = JSON.parse(text))
  });
  return { status, data };
}

test("单件与分批 stat 沿用同一判据，隐藏文件、缺件、不可读各自回报", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yan-work-stat-")),
    route = createArchive({ archiveHome: () => root })["POST /api/archive/stat"],
    file = path.join(root, ".gitignore"),
    missing = path.join(root, "missing.md"),
    notDir = path.join(file, "child.md"),
    denied = path.join(root, "denied.md"),
    relative = "relative.md";
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(file, "abc");
  const realStat = fs.promises.stat;
  const disk = t.mock.method(fs.promises, "stat", async target => {
    if (target === denied) throw Object.assign(Error("denied"), { code: "EACCES" });
    // Windows 上子路径可能回来 ENOENT；固定此处为 ENOTDIR，再单测不丢这种缺件。
    if (target === notDir) throw Object.assign(Error("not a directory"), { code: "ENOTDIR" });
    return realStat(target);
  });
  const stat = target => statRequest(route, { path: target });
  const present = await stat(file),
    absent = await stat(missing),
    absentBelowFile = await stat(notDir),
    directory = await stat(root),
    unreadable = await stat(denied),
    invalid = await stat(relative);
  assert.equal(present.status, 200);
  assert.equal(present.data.kind, "file");
  assert.equal(present.data.size, 3);
  assert.ok(present.data.modifiedAt);
  assert.deepEqual(absent, { status: 200, data: { kind: "missing", path: missing } });
  assert.deepEqual(absentBelowFile, { status: 200, data: { kind: "missing", path: notDir } });
  assert.equal(directory.status, 200);
  assert.equal(directory.data.kind, "dir");
  assert.deepEqual(unreadable, { status: 400, data: { error: "denied" } });
  assert.equal(invalid.status, 400);
  assert.match(invalid.data.error, /完整的绝对路径/);

  disk.mock.resetCalls();
  const paths = [denied, file, missing, root, relative, notDir, file];
  const batch = await statRequest(route, { paths });
  assert.deepEqual(batch, {
    status: 200,
    data: {
      entries: [
        { kind: "unreadable", ...unreadable.data },
        present.data,
        absent.data,
        directory.data,
        { kind: "unreadable", ...invalid.data },
        absentBelowFile.data,
        present.data
      ]
    }
  });
  assert.deepEqual(
    disk.mock.calls.map(call => call.arguments[0]),
    paths.filter(target => target !== relative)
  );
  fs.unlinkSync(file);
  assert.deepEqual(await statRequest(route, { paths: [file] }), { status: 200, data: { entries: [{ kind: "missing", path: file }] } });

  disk.mock.resetCalls();
  assert.equal((await statRequest(route, { paths: Array(17).fill(root) })).status, 400);
  assert.equal((await statRequest(route, { paths: root })).status, 400);
  assert.equal(disk.mock.callCount(), 0);
});

test("一件 stat 到点仍未回，只把该件留空，已回的成功、缺件和不可读照交", async t => {
  const root = os.tmpdir(),
    route = createArchive({ archiveHome: () => root })["POST /api/archive/stat"],
    [slow, file, missing, denied] = ["slow", "file", "missing", "denied"].map(name => path.join(root, name)),
    facts = { isDirectory: () => false, size: 42, mtime: new Date(0) },
    slowStat = Promise.withResolvers();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(fs.promises, "stat", async target => {
    if (target === slow) return slowStat.promise;
    if (target === missing) throw Object.assign(Error("missing"), { code: "ENOENT" });
    if (target === denied) throw Object.assign(Error("denied"), { code: "EACCES" });
    return facts;
  });
  let response;
  const request = statRequest(route, { paths: [slow, file, missing, denied] }).then(result => (response = result));
  const settle = () => new Promise(resolve => setImmediate(resolve));
  try {
    await settle();
    t.mock.timers.tick(6999);
    await settle();
    assert.equal(response, undefined);
    t.mock.timers.tick(1);
    await settle();
    assert.deepEqual(response, {
      status: 200,
      data: {
        entries: [
          null,
          { kind: "file", path: file, name: "file", size: 42, modifiedAt: new Date(0).toISOString() },
          { kind: "missing", path: missing },
          { kind: "unreadable", error: "denied" }
        ]
      }
    });
  } finally {
    slowStat.resolve(facts);
    await request;
  }
});

test("工作区显示项目点文件与 .yan（目录记忆在那里），卷宗仍略过；数量与可见项一致", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yan-work-visible-")),
    route = createArchive({ archiveHome: () => root })["POST /api/archive/list"];
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of [".github", ".git", ".yan", SCRATCH_DIR, "src", "dist"]) fs.mkdirSync(path.join(root, dir));
  for (const file of [".gitignore", "src/.config", "src/main.js"]) fs.writeFileSync(path.join(root, file), "x");
  const list = async workspace => {
    let data;
    const body = JSON.stringify({ root, depth: 1, scratch: false, workspace });
    await route(Readable.from([Buffer.from(body)]), {
      writeHead: code => assert.equal(code, 200),
      end: body => (data = JSON.parse(body))
    });
    return data;
  };
  const work = await list(true);
  const files = work.entries.map(file => file.name);
  assert.deepEqual(files, [".gitignore"]);
  const dirs = work.dirs.map(dir => dir.name);
  // .yan 与项目点文件同列：用户有时要翻目录记忆与图（2026-12-02）
  assert.deepEqual(dirs, [".github", ".yan", "src"]);
  assert.equal(work.dirs.find(dir => dir.name === ".yan").files, 0);
  assert.equal(work.dirs.find(dir => dir.name === "src").files, 2);
  const archive = await list(false);
  assert.deepEqual(archive.entries, []);
  const archiveDirs = archive.dirs.map(dir => dir.name);
  assert.deepEqual(archiveDirs, ["dist", "src"]);
  assert.equal(archive.dirs[1].files, 1);
});

test("子夹数量统计迟迟不返回时，工作区仍能展示目录", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yan-work-slow-count-")),
    child = path.join(root, "slow"),
    route = createArchive({ archiveHome: () => root })["POST /api/archive/list"];
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(child);
  const readdir = fs.promises.readdir;
  t.mock.method(fs.promises, "readdir", async (dir, ...args) => {
    if (dir === child) return new Promise(() => {});
    return readdir(dir, ...args);
  });
  let data;
  const body = JSON.stringify({ root, depth: 1, scratch: false, workspace: true });
  await route(Readable.from([Buffer.from(body)]), {
    writeHead: code => assert.equal(code, 200),
    end: body => (data = JSON.parse(body))
  });
  const dirs = data.dirs.map(dir => dir.name);
  assert.deepEqual(dirs, ["slow"]);
  assert.equal(data.dirs[0].files, undefined);
});
