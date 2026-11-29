import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const writeTextAtomic = createRequire(import.meta.url)("../../server/work/atomic.js");

test("替换遇到短暂占用：退避重试后写成", async () => {
  const parent = path.resolve("test/.tmp");
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, "atomic-retry-"));
  const file = path.join(dir, "draft.txt");
  fs.writeFileSync(file, "原文");
  const rename = fs.promises.rename;
  let calls = 0;
  try {
    fs.promises.rename = async (from, to) => {
      if (++calls < 3) throw Object.assign(Error("模拟短暂占用"), { code: "EPERM" });
      return rename(from, to);
    };
    await writeTextAtomic(file, "新文");
  } finally {
    fs.promises.rename = rename;
  }
  try {
    assert.equal(fs.readFileSync(file, "utf8"), "新文");
    assert.equal(calls, 3);
    assert.deepEqual(fs.readdirSync(dir), ["draft.txt"]);
  } finally {
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
});

test("名字里带冒号：失败也不留下空壳临时件", { skip: process.platform !== "win32" }, async () => {
  const parent = path.resolve("test/.tmp");
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, "atomic-colon-"));
  try {
    await writeTextAtomic(path.join(dir, "a.txt:ads"), "hidden").catch(() => {});
    assert.deepEqual(
      fs.readdirSync(dir).filter(name => name.startsWith(".")),
      [],
      "临时件名里的冒号曾把 .a.txt 变成数据流、失败后留下空壳"
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
});

test("文件替换失败时保留原文并清理临时文件", async () => {
  const parent = path.resolve("test/.tmp");
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, "atomic-"));
  const file = path.join(dir, "draft.txt");
  fs.writeFileSync(file, "原文");
  const rename = fs.promises.rename;
  try {
    fs.promises.rename = async () => {
      throw Error("模拟替换失败");
    };
    await assert.rejects(writeTextAtomic(file, "新文"), /模拟替换失败/);
  } finally {
    fs.promises.rename = rename;
  }
  try {
    assert.equal(fs.readFileSync(file, "utf8"), "原文");
    assert.deepEqual(fs.readdirSync(dir), ["draft.txt"]);
    await writeTextAtomic(file, "新文");
    assert.equal(fs.readFileSync(file, "utf8"), "新文");
  } finally {
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
});
