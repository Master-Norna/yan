import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("通知失败不打断作答，点击按同根的对话编号定位", t => {
  const f = load([
    "notifyDesktop",
    "setup: open => { store.settings.notify = true; document.hasFocus = () => false; window.focus = () => {}; openConversation = open; }",
    "replace: c => { store.conversations = [c]; }",
    "move: () => { bootstrap.store = { root: 'other' }; }"
  ]);
  let clicked, opened;
  f.setup(id => (opened = id));
  const previous = globalThis.Notification;
  t.after(() => {
    if (previous === undefined) delete globalThis.Notification;
    else globalThis.Notification = previous;
  });
  globalThis.Notification = class {
    static permission = "granted";
    constructor() {
      throw Error("unavailable");
    }
  };
  const c = { id: "c", title: "题" };
  assert.doesNotThrow(() => f.notifyDesktop(c, "body"));
  globalThis.Notification = class {
    static permission = "granted";
    constructor() {
      clicked = this;
    }
    close() {}
  };
  f.notifyDesktop(c, "body");
  f.replace({ ...c });
  clicked.onclick();
  assert.equal(opened, "c");
  opened = undefined;
  f.move();
  clicked.onclick();
  assert.equal(opened, undefined);
});
