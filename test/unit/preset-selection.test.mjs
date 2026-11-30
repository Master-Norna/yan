import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("组内待发对话可改选预设或本色，另起时恢复继承", () => {
  const f = load([
    "store",
    "presetOf",
    "activeProfile",
    "selectPreset",
    "pendingCommandPolicy",
    "reset: () => { pendingPresetId = null; pendingPresetPolicy = ''; pendingProfileId = ''; }",
    "setup: () => { currentId = null; saveStore = renderHeader = renderSendButtons = closeModelMenu = () => {}; }"
  ]);
  f.setup();
  f.store.profiles = [{ id: "a" }, { id: "b" }];
  f.store.settings.presets = [
    { id: "a", profileId: "a", policy: "auto" },
    { id: "b", profileId: "b", policy: "ask" }
  ];
  f.store.settings.groups = [{ id: "g", presetId: "a" }];
  f.store.settings.pendingGroupId = "g";
  assert.equal(f.presetOf(null).id, "a");
  assert.equal(f.activeProfile(null).id, "a");
  assert.equal(f.pendingCommandPolicy(), "auto");
  f.selectPreset("b");
  assert.equal(f.presetOf(null).id, "b");
  assert.equal(f.presetOf(null).policy, "ask");
  assert.equal(f.activeProfile(null).id, "b");
  f.selectPreset("");
  assert.equal(f.presetOf(null), null);
  assert.equal(f.pendingCommandPolicy(), "ask");
  assert.equal(f.activeProfile(null).id, "b");
  f.reset();
  assert.equal(f.pendingCommandPolicy(), "auto");
  assert.equal(f.presetOf(null).id, "a");
  assert.equal(f.activeProfile(null).id, "a");
});
