import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const { selectRelease, releaseName, programDirOf } = createRequire(import.meta.url)("../../server/update.js");
const { extractZip } = createRequire(import.meta.url)("../../server/update-runner.js");
const name = "yan-1.10.0-win-x64.zip";
const url = "https://github.com/Master-Norna/yan/releases/download/v1.10.0/" + name;
const release = {
  tag_name: "v1.10.0",
  draft: false,
  prerelease: false,
  assets: [{ name, state: "uploaded", browser_download_url: url }]
};

test("更新只比较正式发布版本，按数字而非字符串排序", () => {
  assert.deepEqual(selectRelease("1.9.9", release, "win32", "x64"), { status: "available", version: "1.10.0", name, url });
  assert.equal(selectRelease("1.10.0", release, "win32", "x64").status, "current");
  assert.equal(selectRelease("2.0.0", release, "win32", "x64").status, "current");
  assert.throws(() => selectRelease("1.9.9", { ...release, draft: true }, "win32", "x64"));
  assert.throws(() => selectRelease("1.9.9", { ...release, prerelease: true }, "win32", "x64"));
  assert.throws(() => selectRelease("1.9.9", { ...release, tag_name: "main" }, "win32", "x64"));
});

test("更新只取当前平台正式 ZIP，不取源码、其他平台或任意地址", () => {
  assert.equal(selectRelease("1.9.9", release, "darwin", "arm64").status, "unavailable");
  assert.equal(selectRelease("1.9.9", release, "linux", "x64").status, "unavailable");
  assert.equal(selectRelease("1.9.9", { ...release, assets: [] }, "win32", "x64").status, "unavailable");
  assert.equal(
    selectRelease(
      "1.9.9",
      { ...release, assets: [{ name, state: "uploaded", browser_download_url: "https://example.com/a.zip" }] },
      "win32",
      "x64"
    ).status,
    "unavailable"
  );
  const macName = "yan-1.10.0-mac-arm64.zip",
    macUrl = "https://github.com/Master-Norna/yan/releases/download/v1.10.0/" + macName;
  assert.equal(
    selectRelease("1.9.9", { ...release, assets: [{ name: macName, state: "uploaded", browser_download_url: macUrl }] }, "darwin", "arm64")
      .url,
    macUrl
  );
});

test("包名与下载地址只照版本与平台拼，不认别的写法", () => {
  assert.deepEqual(releaseName("1.4.13", "win32", "x64"), {
    version: "1.4.13",
    target: "win-x64",
    name: "yan-1.4.13-win-x64.zip",
    url: "https://github.com/Master-Norna/yan/releases/download/v1.4.13/yan-1.4.13-win-x64.zip"
  });
  assert.throws(() => releaseName("1.4", "win32", "x64"));
  assert.throws(() => releaseName("1.4.13", "linux", "x64"));
  assert.throws(() => releaseName("../1.4.13", "win32", "x64"));
});

test("自动安装认便携包的布局，不认外层目录名；源码或系统 Node 不替换", () => {
  const layout = dir => {
    const files = new Set([path.join(dir, "言.exe"), path.join(dir, "server.js"), path.join(dir, "node", "node.exe")]);
    return p => files.has(p);
  };
  // 解压后把「言」改了名，布局仍在，照样能更新
  for (const dir of [path.resolve("apps/言"), path.resolve("apps/Yan-portable")]) {
    const win = path.join(dir, "node", "node.exe");
    assert.equal(programDirOf(win, "win32", layout(dir)), dir);
  }
  // 少了启动器或入口，就不是可自动替换的便携包
  assert.equal(
    programDirOf(path.join(path.resolve("apps/言"), "node", "node.exe"), "win32", p =>
      ["言.exe", path.join("node", "node.exe")].some(name => p.endsWith(name))
    ),
    ""
  );
  assert.equal(
    programDirOf(path.join(path.resolve("apps/言"), "node", "node.exe"), "win32", () => false),
    ""
  );
  assert.equal(
    programDirOf(path.resolve("Program Files/nodejs/node.exe"), "win32", () => true),
    ""
  );

  const mac = path.resolve("apps/言 改过名");
  const macLayout = p => [path.join(mac, "start.command"), path.join(mac, "server.js")].includes(p);
  assert.equal(programDirOf(path.join(mac, "node", "bin", "node"), "darwin", macLayout), mac);
  assert.equal(
    programDirOf(path.join(mac, "node", "bin", "node"), "darwin", () => false),
    ""
  );
  assert.equal(
    programDirOf(path.resolve("usr/local/bin/node"), "darwin", () => true),
    ""
  );
});

function makeZip(files) {
  const chunks = [],
    central = [];
  let offset = 0;
  for (const [entry, content] of Object.entries(files)) {
    const data = Buffer.from(content),
      name = Buffer.from(entry, "utf8"),
      crc = zlib.crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const entryHeader = Buffer.alloc(46);
    entryHeader.writeUInt32LE(0x02014b50, 0);
    entryHeader.writeUInt16LE(20, 4);
    entryHeader.writeUInt16LE(20, 6);
    entryHeader.writeUInt16LE(0x0800, 8);
    entryHeader.writeUInt32LE(crc, 16);
    entryHeader.writeUInt32LE(data.length, 20);
    entryHeader.writeUInt32LE(data.length, 24);
    entryHeader.writeUInt16LE(name.length, 28);
    entryHeader.writeUInt32LE(offset, 42);
    central.push(entryHeader, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(central),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, directory, end]);
}

test("ZIP 解开后子目录、中文名与内容都对得上", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-zip-"));
  try {
    const zip = path.join(dir, "包.zip");
    fs.writeFileSync(zip, makeZip({ "言/package.json": '{"version":"1.4.13"}', "言/子目录/文.txt": "你好" }));
    assert.equal(extractZip(zip, path.join(dir, "out")), 2);
    assert.equal(fs.readFileSync(path.join(dir, "out", "言", "package.json"), "utf8"), '{"version":"1.4.13"}');
    assert.equal(fs.readFileSync(path.join(dir, "out", "言", "子目录", "文.txt"), "utf8"), "你好");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ZIP 里的路径指到目标目录之外时整包不认", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-zip-"));
  try {
    const zip = path.join(dir, "坏.zip");
    fs.writeFileSync(zip, makeZip({ "../越界.txt": "不" }));
    assert.throws(() => extractZip(zip, path.join(dir, "out")), /指向目录外/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
