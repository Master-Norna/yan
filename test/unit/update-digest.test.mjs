// 更新包的完整性：要装的那一份必须与发布方给的 SHA-256 相符，缓存里翻出来的也照这套核
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const { verifyPackage, reusablePackage } = createRequire(import.meta.url)("../../server/update.js");
// verifyPackage 只看头 4 字节与摘要，不解析 ZIP，所以这里不必造一份真能解开的包
const zipBytes = text => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from(text, "utf8")]);
const digestOf = bytes => createHash("sha256").update(bytes).digest("hex");

test("更新包要核发布方给的 SHA-256：魔数、长度、摘要三样", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-digest-"));
  try {
    const file = path.join(dir, "包.zip"),
      bytes = zipBytes('{"version":"1.4.13"}');
    fs.writeFileSync(file, bytes);
    assert.equal(await verifyPackage(file, { digest: digestOf(bytes), expected: bytes.length }), bytes.length);
    // 长短对、字节被换过：摘要这一关拦下
    await assert.rejects(() => verifyPackage(file, { digest: digestOf(zipBytes("别的")) }), /校验值不符/);
    await assert.rejects(() => verifyPackage(file, { expected: bytes.length + 1 }), /没有下载完整/);
    fs.writeFileSync(file, "这根本不是 ZIP");
    await assert.rejects(() => verifyPackage(file, { digest: digestOf(bytes) }), /不是 ZIP 包/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("缓存里那一份核得过才复用，核不过就删掉重下", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-digest-"));
  try {
    const file = path.join(dir, "包.zip"),
      bytes = zipBytes('{"version":"1.4.13"}'),
      digest = digestOf(bytes);
    // 只看「文件在、非空」就复用，等于把半截的、坏掉的包一直留在那儿
    fs.writeFileSync(file, Buffer.concat([bytes, Buffer.from("多出来的半截")]));
    assert.equal(await reusablePackage(file, digest), 0);
    assert.equal(fs.existsSync(file), false);
    fs.writeFileSync(file, bytes);
    assert.equal(await reusablePackage(file, digest), bytes.length);
    assert.equal(fs.existsSync(file), true);
    // 空文件不算缓存
    fs.writeFileSync(file, "");
    assert.equal(await reusablePackage(file, digest), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
