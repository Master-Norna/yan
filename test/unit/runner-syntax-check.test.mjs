import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkSyntax } from "../helpers/syntax-check.mjs";

function fixture(t, sources) {
  const root = mkdtempSync(path.join(tmpdir(), "yan-syntax-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "prompts"));
  mkdirSync(path.join(root, "server"));
  copyFileSync(new URL("../../server/build.js", import.meta.url), path.join(root, "server/build.js"));
  for (const [file, text] of Object.entries(sources)) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  return root;
}

test("语法关允许 CommonJS 顶层 return，不执行桥接、页面源码或拼接产物", t => {
  const root = fixture(t, {
    "server.js": '#!/usr/bin/env node\nthrow Error("不应执行桥接");\nreturn;',
    "server/work/fixture.js": "return;",
    "web/theme-boot.js": 'throw Error("不应执行页面脚本");',
    "prompts/fixture.js": 'throw Error("不应执行提示词");',
    "src/nested/fixture.js": 'throw Error("不应执行页面源码");'
  });
  assert.equal(checkSyntax(root), 6);
});

test("逐件检查浏览器 Script：拒绝顶层 return 并标出文件和行号", t => {
  const root = fixture(t, { "src/nested/fixture.js": "// 第一行\nreturn;\n" });
  assert.throws(
    () => checkSyntax(root),
    /语法检查失败：src\/nested\/fixture\.js\nsrc\/nested\/fixture\.js:2\b[\s\S]*SyntaxError: Illegal return/
  );
});

test("CommonJS 声明不能与包裹函数的 require 参数相撞", t => {
  const root = fixture(t, { "server/work/fixture.js": "let require;\n" });
  assert.throws(() => checkSyntax(root), /语法检查失败：server\/work\/fixture\.js\nserver\/work\/fixture\.js:1\b[\s\S]*SyntaxError:/);
});

test("真实 support.js 语法关能发现单件合法、拼接后冲突的声明", t => {
  const root = fixture(t, { "src/10-a.js": "let shared;\n", "src/20-b.js": "let shared;\n" });
  assert.throws(() => checkSyntax(root), /语法检查失败：support\.js\nsupport\.js:\d+\b[\s\S]*SyntaxError: Identifier 'shared'/);
});
