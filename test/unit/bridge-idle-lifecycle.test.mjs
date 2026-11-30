import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";

const createIdleTracker = createRequire(import.meta.url)("../../server/lifecycle.js");

test("总线退出后普通 HTTP 仍保活，最后一个响应结束后才起算宽限", () => {
  let now = 0;
  const tracker = createIdleTracker(() => now);
  const bus = new EventEmitter(),
    model = new EventEmitter();
  tracker.track(bus);
  tracker.track(model);
  bus.emit("close");
  now = 60000;
  assert.equal(tracker.idle(), false);
  model.emit("finish");
  model.emit("close"); // finish 与 close 不重复结算
  now += 29999;
  assert.equal(tracker.idle(), false);
  now++;
  assert.equal(tracker.idle(), true);
  const heartbeat = new EventEmitter();
  tracker.track(heartbeat);
  heartbeat.emit("finish");
  assert.equal(tracker.idle(), false);
});
