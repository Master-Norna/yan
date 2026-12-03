// 解包的边界：条目名、链接目标、真实落点都得在目标之内；解开的总量按实际写出的字节算
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const { extractZip } = createRequire(import.meta.url)("../../server/update-runner.js");
// 造一份最小 ZIP：条目可以带 unix 权限位（0xa1ff 是软链），用来试「解出来的东西落在哪儿」
function makeZip(files) {
  const chunks = [],
    central = [];
  let offset = 0;
  for (const [entry, spec] of Object.entries(files)) {
    const content = typeof spec === "string" ? spec : spec.content,
      mode = typeof spec === "string" ? 0 : spec.mode || 0;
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
    entryHeader.writeUInt32LE(((mode & 0xffff) << 16) >>> 0, 38);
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
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "yan-extract-"));

test("ZIP 里的软链指到包外时整包不认，指在包内的（真包形态）照旧解开", () => {
  const dir = tempDir();
  try {
    const bad = path.join(dir, "坏.zip");
    fs.writeFileSync(bad, makeZip({ "言/外链": { content: "../../外面.txt", mode: 0xa1ff } }));
    assert.throws(() => extractZip(bad, path.join(dir, "out-bad")), /指到目录外的链接/);

    // 真的 mac 包里是 node/bin/npm → ../lib/node_modules/npm/bin/npm-cli.js 这种相对链接
    const npmLink = "../lib/node_modules/npm/bin/npm-cli.js",
      good = path.join(dir, "好.zip");
    fs.writeFileSync(good, makeZip({ "言/node/bin/npm": { content: npmLink, mode: 0xa1ff } }));
    const out = path.join(dir, "out-good");
    assert.equal(extractZip(good, out), 1);
    const link = path.join(out, "言", "node", "bin", "npm");
    if (process.platform === "win32") assert.equal(fs.readFileSync(link, "utf8"), npmLink);
    else assert.equal(fs.readlinkSync(link), npmLink);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("解开后的总量按实际写出的字节算，中央目录里报的大小不作数", () => {
  const dir = tempDir();
  try {
    const zip = path.join(dir, "大.zip");
    fs.writeFileSync(zip, makeZip({ "言/大.txt": "x".repeat(4096) }));
    assert.throws(() => extractZip(zip, path.join(dir, "out"), 1024), /超过大小上限/);
    assert.equal(fs.existsSync(path.join(dir, "out", "言", "大.txt")), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("目标目录里原有的链接不会把写入带出去", t => {
  const dir = tempDir();
  try {
    const out = path.join(dir, "out"),
      away = path.join(dir, "别处");
    fs.mkdirSync(out, { recursive: true });
    fs.mkdirSync(away, { recursive: true });
    // 先在目标里埋一条指向外面的链接：解包若顺着它写，外面就会落件
    try {
      fs.symlinkSync(away, path.join(out, "言"), "junction");
    } catch {
      return t.skip("本机建不了链接（需要开发者模式或管理员）");
    }
    const zip = path.join(dir, "包.zip");
    fs.writeFileSync(zip, makeZip({ "言/evil.txt": "不该落在这里" }));
    assert.throws(() => extractZip(zip, out), /写到目录外/);
    assert.equal(fs.existsSync(path.join(away, "evil.txt")), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
