// 跨平台提示文案：界面与页面脚本里对用户说的字，不该只写 Windows 的启动脚本。
// 非注释的行里提到 start.cmd 的，必须一并写出 macOS 的 start.command（注释不算）。
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) yield* walk(`${dir}/${entry.name}`);
    else if (entry.name.endsWith(".js")) yield `${dir}/${entry.name}`;
  }
}

test("跨平台文案：用户看得见的地方写 start.cmd，必同时写出 start.command", () => {
  const files = [`${root}web/index.html`, `${root}i18n/en.js`, ...walk(`${root}src`)];
  const bad = [];
  for (const file of files) {
    const rel = file.slice(root.length).replace(/\\/g, "/");
    readFileSync(file, "utf8")
      .split(/\r?\n/)
      .forEach((line, i) => {
        const trimmed = line.trim();
        if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("<!--")) return;
        if (!line.includes("start.cmd") || line.includes("start.command")) return;
        bad.push(`${rel}:${i + 1}: ${trimmed}`);
      });
  }
  assert.deepEqual(bad, []);
});
