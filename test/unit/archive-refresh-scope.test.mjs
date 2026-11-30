import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("卷宗换根：旧请求及排队请求都不能接手新根列表", async () => {
  const requests = [];
  let root = "old";
  const f = load([
    "refreshArchive",
    "entries: () => archiveEntries",
    "reset: () => { bootstrap.store = {}; resetArchiveState(); }",
    `setup: (request, getRoot) => {
      bootstrap = { store: {} }; bridge = request; archiveDir = getRoot;
      renderLibraryCount = () => {}; syncDeliverables = () => {}; renderLibrary = () => {};
    }`
  ]);
  const request = (route, body) => new Promise(resolve => requests.push({ root: body.root, resolve }));
  f.setup(request, () => root);
  const old = f.refreshArchive(),
    queued = f.refreshArchive();
  root = "new";
  f.reset();
  assert.equal(f.entries(), null);
  const next = f.refreshArchive();
  assert.deepEqual(
    requests.map(request => request.root),
    ["old", "new"]
  );
  requests[1].resolve({ entries: [{ path: "new.txt" }] });
  await next;
  requests[0].resolve({ entries: [{ path: "old.txt" }] });
  await Promise.all([old, queued]);
  assert.deepEqual(f.entries(), [{ path: "new.txt" }]);
  assert.equal(requests.length, 2);
});
