import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("旁注增删只在认领且对象仍有效时修改", async () => {
  const c = { id: "c", messages: [{ id: "m" }], threads: [] },
    other = { id: "other", messages: [], threads: [] };
  let resolve,
    saved = 0;
  const f = load([
    "createThread",
    "removeSideThread",
    "setup: (c, other, claim, save) => { store.conversations = [c, other]; currentId = c.id; claimTurn = claim; saveStore = save; renderConversation = () => {}; openSidePanel = id => { sideThreadId = id; }; openSideIndex = closeSidePanel = () => {}; }",
    "open: id => { currentId = id; }",
    "move: () => { bootstrap.store = { root: 'other' }; }"
  ]);
  f.setup(
    c,
    other,
    () => new Promise(done => (resolve = done)),
    () => saved++
  );
  let adding = f.createThread({ messageId: "m" });
  resolve(false);
  await adding;
  assert.equal(c.threads.length, 0);
  adding = f.createThread({ messageId: "m" });
  f.open("other");
  resolve(true);
  await adding;
  assert.equal(c.threads.length, 0);
  f.open("c");
  adding = f.createThread({ messageId: "m" });
  resolve(true);
  await adding;
  assert.equal(c.threads.length, 1);
  let removing = f.removeSideThread();
  f.move();
  resolve(true);
  await removing;
  assert.equal(c.threads.length, 1);
  removing = f.removeSideThread();
  resolve(true);
  await removing;
  assert.equal(c.threads.length, 0);
  assert.equal(saved, 2);
});
