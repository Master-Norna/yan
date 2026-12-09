// set_timer 的 at 按写下的字段核对：Date 会把不存在的日子与越界的时分悄悄进位
// （2027-02-29 变成 3 月 1 日、09:99 变成 10:39）。宁可回错，也不能约成另一个时刻。
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const { timerDue } = load(["timerDue"]);

test("不存在的日子与越界的时分回错，不让 Date 进位", () => {
  for (const at of [
    "2027-02-29 09:00",
    "2026-02-30 09:00",
    "2027-04-31 09:00",
    "2027-13-01 09:00",
    "2027-00-10 09:00",
    "2027-01-00 09:00",
    "2099-12-10 24:00",
    "2099-12-10 09:60",
    "2099-12-10 09:00:60",
    "24:00",
    "09:60"
  ])
    assert.ok("error" in timerDue({ at }), at);
});

test("写得对的时刻照收，due 就是写下的那一刻", () => {
  const { due } = timerDue({ at: "2099-03-01 09:05" });
  const at = new Date(/** @type {number} */ (due));
  assert.deepEqual([at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes()], [2099, 2, 1, 9, 5]);
  // 闰日是真的：不许把 2 月 29 日一并拒了
  const leap = timerDue({ at: "2096-02-29 08:00" });
  assert.equal(new Date(/** @type {number} */ (leap.due)).getDate(), 29);
});

test("只写钟点时落在下一个这个钟点", () => {
  const { due } = timerDue({ at: "09:00" });
  assert.ok(/** @type {number} */ (due) > Date.now());
  const at = new Date(/** @type {number} */ (due));
  assert.deepEqual([at.getHours(), at.getMinutes(), at.getSeconds()], [9, 0, 0]);
});

test("斜杠写法、纯日期与带时区的 ISO 也照样核对，不让 Date.parse 自己进位", () => {
  for (const at of [
    "2027-02-29",
    "2027/2/29 09:00",
    "2027/2/29",
    "2100-02-29T09:00:00Z",
    "2100-02-29T09:00:00+08:00",
    // ISO 认 24:00 是当日末，Date.parse 会挪到次日；本地写法不收 24 点，带时区的也不收
    "2099-12-10T24:00:00Z",
    "2099-12-10T24:00:00+08:00",
    "2099-12-10 24:00:00Z"
  ])
    assert.ok("error" in timerDue({ at }), at);
  // 写得对的照收
  const day = timerDue({ at: "2099-03-01" }),
    slash = timerDue({ at: "2099/03/01 09:05" }),
    zoned = timerDue({ at: "2099-03-01T09:00:00Z" });
  assert.deepEqual([new Date(/** @type {number} */ (day.due)).getDate(), new Date(/** @type {number} */ (slash.due)).getMinutes()], [1, 5]);
  assert.equal(new Date(/** @type {number} */ (zoned.due)).getUTCHours(), 9);
});

test("after 是秒数，照旧往后推", () => {
  const { due } = timerDue({ after: 90 });
  assert.ok(/** @type {number} */ (due) >= Date.now() + 89000);
});

test("短钟点落入夏令时缺口时回错，不把 02:30 悄悄约成 03:30", t => {
  const oldTZ = process.env.TZ;
  process.env.TZ = "America/New_York";
  t.after(() => {
    if (oldTZ === undefined) delete process.env.TZ;
    else process.env.TZ = oldTZ;
  });
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-03-14T03:00:00Z") }); // 13 日当地 22:00
  assert.ok("error" in timerDue({ at: "02:30" }), "次日的钟点不存在");
  t.mock.timers.setTime(new Date("2027-03-14T06:00:00Z").getTime()); // 14 日当地 01:00
  assert.ok("error" in timerDue({ at: "02:30" }), "当日尚未到那个钟点，但它不存在");
  t.mock.timers.setTime(new Date("2027-03-14T07:15:00Z").getTime()); // 14 日当地 03:15
  assert.equal(timerDue({ at: "02:30" }).due, Date.parse("2027-03-15T06:30:00Z"), "过了名义钟点，次日照约");
});
