// 更新包的完整性：要装的那一份必须与发布方给的 SHA-256 相符，缓存里翻出来的也照这套核
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const { verifyPackage, reusablePackage, verifyInstalledPackage } = createRequire(import.meta.url)("../../server/update.js");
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

// 报告 06：下载与安装可能隔很久，安装那一步不能只按「更新/里有个同名 zip」认包。
// 下载核过的摘要记在旁边，装之前按同一份再核一次；旧包没有记录就照发布信息再取一次，取不到不装。
test("安装前复核下载时验过的摘要：不符就删包，缺记录时可再取一次", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-digest-"));
  try {
    const file = path.join(dir, "包.zip"),
      bytes = zipBytes('{"version":"1.4.13"}'),
      good = digestOf(bytes),
      bad = digestOf(zipBytes("别的"));
    // 下载时记下的摘要对得上：放行
    fs.writeFileSync(file, bytes);
    fs.writeFileSync(`${file}.sha256`, `${good}\n`);
    assert.equal(await verifyInstalledPackage(file), bytes.length);
    // 安装前被换过：拒装，包与记录一并删掉，让页面重新下载
    fs.writeFileSync(`${file}.sha256`, `${bad}\n`);
    await assert.rejects(() => verifyInstalledPackage(file), /校验值不符.*已删除/);
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.existsSync(`${file}.sha256`), false);
    // 旧版本下下来的包没有记录：照发布信息再取一次，取到就补记下来
    fs.writeFileSync(file, bytes);
    assert.equal(await verifyInstalledPackage(file, { refetch: async () => good }), bytes.length);
    assert.equal(fs.readFileSync(`${file}.sha256`, "utf8").trim(), good);
    // 没有记录、也取不到：不装
    fs.rmSync(`${file}.sha256`);
    await assert.rejects(() => verifyInstalledPackage(file), /缺少下载时核对过的校验值/);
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
