// 游目入口立轴的「在用」：只有在浏览器真连着时，调用在途、这一答用过、歇手八秒内才算。
// 浏览器关掉之后，那些账（答上的、帮手的、在途的）都作罢——都关了还摆着「在用」，人只当它没关。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const fixture = () => load(["stageActing", "stage", "requestJobs", "crews"]);
const old = () => Date.now() - 60_000;

test("浏览器没连着：用过浏览器的答还没收尾也不摆", () => {
  const f = fixture();
  f.stage.ws = null;
  f.stage.launching = null;
  f.stage.busy = 0;
  f.stage.lastAct = Date.now();
  f.stage.usedBy.add("c1");
  f.requestJobs.set("c1", {});
  assert.equal(f.stageActing(), false);
});

test("浏览器没连着：帮手还挂着也不摆", () => {
  const f = fixture();
  f.stage.ws = null;
  f.stage.launching = null;
  f.stage.busy = 0;
  f.stage.lastAct = old();
  f.stage.usedBy.add("c1");
  f.crews.set("c1", [{ sub: { waiting: true } }]);
  assert.equal(f.stageActing(), false);
});

test("浏览器没连着：调用还在途也不摆，摆的是正在打开它的那一下", () => {
  const f = fixture();
  f.stage.ws = null;
  f.stage.busy = 1;
  f.stage.lastAct = Date.now();
  f.stage.launching = null;
  assert.equal(f.stageActing(), false);
  f.stage.launching = Promise.resolve();
  assert.equal(f.stageActing(), true);
});

test("浏览器连着：调用在途、答用过、歇手八秒内都算在用", () => {
  const f = fixture();
  f.stage.ws = {};
  f.stage.launching = null;
  f.stage.lastAct = old();
  assert.equal(f.stageActing(), false);
  f.stage.busy = 1;
  assert.equal(f.stageActing(), true);
  f.stage.busy = 0;
  f.stage.usedBy.add("c1");
  f.requestJobs.set("c1", {});
  assert.equal(f.stageActing(), true);
  f.requestJobs.delete("c1");
  assert.equal(f.stageActing(), false);
  f.stage.lastAct = Date.now();
  assert.equal(f.stageActing(), true);
});

test("浏览器连着：这一答收尾后，用过的账清掉", () => {
  const f = fixture();
  f.stage.ws = {};
  f.stage.busy = 0;
  f.stage.lastAct = old();
  f.stage.usedBy.add("c1");
  assert.equal(f.stageActing(), false);
  assert.equal(f.stage.usedBy.size, 0);
});
