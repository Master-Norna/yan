import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("候只凭已递上的投递号确认，不把待寄和暂存当成已递", () => {
  const f = load(["timerReportSeen", "timerReportSaved", "chatBases"]);
  const relay = { step: "s", title: "候", ok: true, kind: "timer", delivery: "f-one" };
  const note = { name: "relay_note", status: "running", relay };
  const c = { id: "c", messages: [{ role: "assistant", steps: [note] }], forks: [], threads: [] };
  c.heldReports = [{ report: "回报", relay }];
  assert.equal(f.timerReportSeen(c, "f-one"), false);
  assert.equal(f.timerReportSeen(c, "f-one", true), true);
  f.chatBases.set("c", JSON.stringify(c));
  assert.equal(f.timerReportSaved("c", "f-one"), false);
  note.status = "done";
  assert.equal(f.timerReportSaved("c", "f-one"), false, "只改内存不能确认");
  f.chatBases.set("c", JSON.stringify(c));
  assert.equal(f.timerReportSaved("c", "f-one"), true);
  assert.equal(f.timerReportSaved("c", "f-two"), false, "周期的下一回不是同一次");
});
