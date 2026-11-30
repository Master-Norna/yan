import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const writeTextAtomic = createRequire(import.meta.url)("../../server/work/atomic.js");

test("原子写重试前重新核对原件，停止后不再替换", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-atomic-")),
    file = path.join(dir, "a.txt"),
    rename = fs.promises.rename;
  try {
    for (const stop of [false, true]) {
      fs.writeFileSync(file, "old");
      const controller = new AbortController();
      let attempts = 0;
      fs.promises.rename = async () => {
        attempts++;
        fs.writeFileSync(file, "external");
        if (stop) controller.abort();
        throw Object.assign(Error("busy"), { code: "EBUSY" });
      };
      await assert.rejects(
        writeTextAtomic(file, "new", controller.signal, async () => (await fs.promises.readFile(file, "utf8")) === "old"),
        stop ? { name: "AbortError" } : { code: "YAN_STALE" }
      );
      assert.equal(attempts, 1);
      assert.equal(fs.readFileSync(file, "utf8"), "external");
      assert.deepEqual(fs.readdirSync(dir), ["a.txt"]);
    }
  } finally {
    fs.promises.rename = rename;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
