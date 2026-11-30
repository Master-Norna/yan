import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../../server/taskbar.js", import.meta.url), "utf8");

test("守护每轮重认浏览器，只摘屏幕外的非最小化窗口", () => {
  assert.match(source, /while \(Alive\(bridge\)\) \{\s+uint browser = Listener\(port\);\s+if \(Browser\(browser\)\)/);
  assert.match(source, /owner == browser && Offscreen\(h\)/);
  assert.match(source, /!IsIconic\(h\)/);
  assert.match(source, /MonitorFromWindow\(h, 0\) == IntPtr.Zero/);
});

test("Windows 原生守护脚本可编译", { skip: process.platform !== "win32" }, () => {
  const cs = source.split("String.raw\x60")[1].split("\x60;")[0];
  const script = "Add-Type -TypeDefinition @'\n" + cs + "\n'@ -ErrorAction Stop";
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], {
    windowsHide: true,
    timeout: 30000
  });
});
