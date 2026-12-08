// 复制只在两处说：copyText 回布尔，copyAndSay 统一说失败、按调用方给成功那句。
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { load } from "./harness.mjs";

const f = load([
  "copyText",
  "copyAndSay",
  `setup: () => {
    globalThis.__toasts = [];
    globalThis.__clip = "";
    document.body.append = () => {};
    document.createElement = () => ({ value: "", select() {}, remove() {}, style: {} });
    document.execCommand = () => false;
    toast = message => globalThis.__toasts.push(message);
  }`,
  `allow: () => { navigator.clipboard = { writeText: async text => { globalThis.__clip = text; } }; }`,
  `deny: () => { navigator.clipboard = { writeText: async () => { throw Error("denied"); } }; }`,
  "toasts: () => globalThis.__toasts",
  "clip: () => globalThis.__clip",
  "clear: () => { globalThis.__toasts = []; }"
]);
f.setup();

test("成功时照调用方的说法报一句，默认「已复制」，内容真进了剪贴板", async () => {
  f.allow();
  f.clear();
  assert.equal(await f.copyAndSay("正文"), true);
  assert.deepEqual(f.toasts(), ["已复制"]);
  assert.equal(f.clip(), "正文");
  f.clear();
  assert.equal(await f.copyAndSay("正文", { ok: "网址已复制" }), true);
  assert.deepEqual(f.toasts(), ["网址已复制"]);
});

test("quiet 只挡成功那句：代码块自己改按钮字，不再弹一条", async () => {
  f.allow();
  f.clear();
  assert.equal(await f.copyAndSay("正文", { quiet: true }), true);
  assert.deepEqual(f.toasts(), []);
});

test("两条路都落空：copyText 回 false，copyAndSay 只报失败，不说「已复制」", async () => {
  f.deny();
  f.clear();
  assert.equal(await f.copyAndSay("正文"), false);
  assert.deepEqual(f.toasts(), ["复制失败，请手动选中后再复制"]);
  f.clear();
  assert.equal(await f.copyText("正文"), false);
  assert.deepEqual(f.toasts(), []);
});

test("复制入口都走 copyAndSay；直接调 copyText 只许在它自己那一段里", () => {
  const root = fileURLToPath(new URL("../../src/", import.meta.url)),
    offenders = [];
  for (const rel of readdirSync(root, { recursive: true })) {
    const file = String(rel).replace(/\\/g, "/");
    if (!file.endsWith(".js") || file === "03-ui-utils.js") continue;
    readFileSync(root + file, "utf8")
      .split("\n")
      .forEach((line, index) => {
        if (/\bcopyText\s*\(/.test(line)) offenders.push(`${file}:${index + 1}`);
      });
  }
  assert.deepEqual(offenders, []);
});
