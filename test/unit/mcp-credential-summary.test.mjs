import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("摘要遮蔽 URL 与参数凭据；原样送回恢复，改目标或重排参数不沿用", () => {
  const { mcpReportMask, mcpUnmask } = load(["mcpReportMask", "mcpUnmask"]);
  const remote = { url: "https://user:my-password@example.test/mcp?token=private-token&mode=read" };
  const local = { command: "node", args: ["server.js", "--token", "private-token", "--api-key=private-key", "--port", "80"] };
  const maskedRemote = mcpReportMask(remote),
    maskedLocal = mcpReportMask(local);
  assert.ok(!JSON.stringify(maskedRemote).includes("my-password"));
  assert.ok(!JSON.stringify(maskedRemote).includes("private-token"));
  assert.ok(!JSON.stringify(maskedLocal).includes("private-token"));
  assert.ok(!JSON.stringify(maskedLocal).includes("private-key"));
  assert.equal(mcpReportMask(local, true).args[2], "private-token");
  assert.deepEqual(mcpUnmask("remote", structuredClone(maskedRemote), remote), remote);
  assert.deepEqual(mcpUnmask("local", structuredClone(maskedLocal), local), local);
  assert.throws(() => mcpUnmask("remote", { url: maskedRemote.url.replace("example.test", "other.test") }, remote), /遮蔽占位/);
  assert.throws(() => mcpUnmask("local", { args: [...maskedLocal.args].reverse() }, local), /遮蔽占位/);
});
