import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const createEnv = createRequire(import.meta.url)("../../server/env/index.js");

test("Windows 环境变更前检查工具进程，失败不占忙态", { skip: process.platform !== "win32" }, async () => {
  const env = createEnv({ envHome: () => "unused", route: handler => handler, inUse: () => true });
  assert.throws(() => env.routes["POST /api/env/prepare"]({}), /本机工具进程仍在运行/);
  await assert.rejects(env.routes["POST /api/env/clear"]({}), /本机工具进程仍在运行/);
  assert.equal(env.busy(), false);
});
