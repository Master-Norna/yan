// 文档中英一一对应：docs/ 与 docs/en/ 下每篇同名成对，两边的目录页都列到，页眉互链对方的同一篇。
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const docs = fileURLToPath(new URL("../../docs/", import.meta.url));
const pages = dir =>
  readdirSync(dir)
    .filter(name => name.endsWith(".md") && name !== "README.md")
    .sort();

test("docs 中英一一对应，目录页都列到", () => {
  const zh = pages(docs),
    en = pages(docs + "en/");
  assert.deepEqual(en, zh);
  const zhIndex = readFileSync(docs + "README.md", "utf8"),
    enIndex = readFileSync(docs + "en/README.md", "utf8");
  for (const name of zh) {
    assert.ok(zhIndex.includes(`(${name})`), `docs/README.md 没列 ${name}`);
    assert.ok(enIndex.includes(`(${name})`), `docs/en/README.md 没列 ${name}`);
  }
  assert.ok(zhIndex.includes("(en/README.md)") && enIndex.includes("(../README.md)"), "目录页互链");
});

test("每篇文档的页眉互链中英两版", () => {
  for (const name of pages(docs)) {
    assert.ok(readFileSync(docs + name, "utf8").includes(`(en/${name})`), `docs/${name} 缺英文页眉链`);
    assert.ok(readFileSync(docs + "en/" + name, "utf8").includes(`(../${name})`), `docs/en/${name} 缺中文页眉链`);
  }
});
