import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../../src/99-start.js", import.meta.url), "utf8");

test("启动中途失败：不露出半初始化界面，重试走整页重载", async () => {
  const title = {},
    detail = {},
    app = {},
    dataset = { booting: "" },
    button = { focus() {} },
    gate = {
      querySelector: selector => (selector === "h1" ? title : detail),
      setAttribute() {},
      appendChild(child) {
        assert.equal(child, button);
      }
    };
  let reloaded = false;
  await runInNewContext(source, {
    $: selector => (selector === "#bridgeGate" ? gate : app),
    document: { documentElement: { dataset }, querySelector: () => null, createElement: () => button },
    location: { reload: () => (reloaded = true) },
    t: value => value,
    console: { error() {} },
    translateStatic() {},
    boot: async () => {
      throw Error("目录读取失败");
    }
  });
  assert.equal(dataset.booting, undefined);
  assert.equal(dataset.bridge, "failed");
  assert.equal(app.inert, true);
  assert.equal(title.textContent, "启动失败");
  assert.equal(detail.textContent, "目录读取失败");
  assert.equal(button.textContent, "重试");
  button.onclick();
  assert.equal(reloaded, true);
});
