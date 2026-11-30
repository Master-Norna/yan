import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { probeSpeed } = createRequire(import.meta.url)("../../server/mirror.js");

test("测速只接受有效的 HTTP 200/206 响应", () => {
  assert.equal(probeSpeed("206 12345"), 12345);
  assert.equal(probeSpeed("200 12.5"), 12.5);
  for (const output of ["404 99999", "500 99999", "302 1234", "000 0", "200 Infinity", "206 -1", ""]) {
    assert.equal(probeSpeed(output), 0, output);
  }
});
