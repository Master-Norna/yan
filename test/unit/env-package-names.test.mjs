import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { droppedPackages } = createRequire(import.meta.url)("../../server/env/package-names.js");

test("Python 包名规范化，保留共享包，卸载使用名称而非版本规格", () => {
  const previous = ["Pillow", "my_lib==1", "My.Lib>=2", "requests"];
  assert.deepEqual(droppedPackages(previous, ["pillow>=10", "requests[socks]"], "pip"), ["my-lib"]);
});

test("npm 区分 scope 并保留改版本的包", () => {
  const previous = ["@scope/tool@1", "@other/tool@2", "typescript@5", "tsx"];
  assert.deepEqual(droppedPackages(previous, ["@scope/tool@2", "typescript@latest"], "npm"), ["@other/tool", "tsx"]);
});

test("无法判断包身份时不误卸", () => {
  assert.deepEqual(droppedPackages(["pillow"], ["https://example.org/package.whl"], "pip"), []);
  assert.deepEqual(droppedPackages(["typescript"], ["./local"], "npm"), []);
  assert.deepEqual(droppedPackages(["./local", "tsx"], [], "npm"), ["tsx"]);
});
