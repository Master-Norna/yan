// 用假时钟驱动实盘约簿和收件箱；故障只注入每项自建的临时目录，不靠权限位或固定等待。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";

const require = createRequire(import.meta.url),
  createChats = require("../../server/chats.js"),
  createTimers = require("../../server/timers.js");
const start = 1_700_000_000_000;
const retry = 5000;

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "yan-timer-retry-")),
    outbox = path.join(home, "到点"),
    bookFile = path.join(home, "约.json");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const logs = t.mock.method(console, "warn", () => {});
  const boot = (now = start, known = () => true) => {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
    const { routes } = createTimers({ home: () => home, known, route: handle => handle });
    // 这些路由都要看一眼没写完的响应（见 server/http.js 的 requestSignal）：给一个不会断的替身
    const response = () => {
      return Object.assign(new EventEmitter(), { destroyed: false, writableEnded: false, writableFinished: false });
    };
    return (action, body = {}, event = "finish") => {
      const res = response();
      const result = routes[`POST /api/timer/${action}`](body, null, res);
      const settle = value => {
        if (event === "finish") res.writableFinished = true;
        else res.destroyed = true;
        res.emit(event);
        return value;
      };
      return result?.then ? result.then(settle) : settle(result);
    };
  };
  const names = () => (fs.existsSync(outbox) ? fs.readdirSync(outbox) : []);
  const pending = () =>
    names()
      .filter(name => name.endsWith(".json"))
      .map(name => JSON.parse(fs.readFileSync(path.join(outbox, name), "utf8")));
  const book = () => JSON.parse(fs.readFileSync(bookFile, "utf8"));
  const tick = ms => t.mock.timers.tick(ms);
  return { home, boot, names, pending, book, bookFile, outbox, logs, tick };
}

const fault = () => Object.assign(Error("模拟原子替换失败"), { code: "EIO" });

test("首约投递两次失败：原约和 due 保留，同批及后续的约先投，无需新建约即恢复", t => {
  const { boot, tick, pending, book, outbox, logs } = fixture(t),
    call = boot();
  const first = call("set", { to: "c", due: start + 100 });
  const peer = call("set", { to: "c", due: start + 100 });
  const later = call("set", { to: "c", due: start + 200 });
  const rename = fs.renameSync,
    read = fs.readFileSync,
    attempts = [];
  let blocked = true;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (path.dirname(to) === outbox && to.endsWith(".json") && JSON.parse(read(from, "utf8")).timer.id === first.id) {
      attempts.push(Date.now());
      if (blocked) throw fault();
    }
    return rename(from, to);
  });

  tick(100);
  assert.deepEqual(book().timers, [first, later]);
  assert.deepEqual(
    pending().map(item => item.timer.id),
    [peer.id]
  );
  tick(100);
  assert.deepEqual(book().timers, [first]);
  assert.deepEqual(
    pending()
      .map(item => item.timer.id)
      .sort(),
    [peer.id, later.id]
  );
  tick(retry - 101);
  assert.deepEqual(attempts, [first.due]);
  tick(1);
  assert.deepEqual(attempts, [first.due, first.due + retry]);
  assert.deepEqual(book().timers, [first]);
  assert.equal(logs.mock.callCount(), 1);
  blocked = false;
  tick(retry);
  assert.deepEqual(attempts, [first.due, first.due + retry, first.due + retry * 2]);
  assert.deepEqual(book().timers, []);
  const recovered = pending().find(item => item.timer.id === first.id);
  assert.equal(recovered.timer.due, first.due);
  assert.equal(recovered.timer.late, retry * 2);
});

test("周期首次投递失败：不先推进；恢复时只补一回并排到原周期的下一格", t => {
  const { boot, tick, pending, book, outbox } = fixture(t),
    call = boot(),
    timer = call("set", { to: "c", due: start + 100, every: 1000 });
  fs.writeFileSync(outbox, "暂时不能作目录");
  tick(100);
  assert.deepEqual(book().timers, [timer]);
  fs.unlinkSync(outbox);
  tick(retry);
  const [first, ...extra] = pending();
  assert.deepEqual(extra, []);
  assert.equal(first.timer.due, timer.due);
  assert.equal(first.timer.late, retry);
  assert.equal(first.timer.next, timer.due + 6000);
  assert.deepEqual(book().timers, [{ ...timer, due: first.timer.next }]);
  assert.equal(call("take", { ids: [first.id] }).fired.length, 1);
  call("ack", { ids: [first.id] });
  tick(999);
  assert.deepEqual(pending(), []);
  tick(1);
  const [next] = pending();
  assert.equal(next.timer.due, first.timer.next);
  assert.notEqual(next.id, first.id);
});

for (const target of ["对话目录", "删除记录", "对话保存时间"])
  test(`到点时${target}暂不可读：保留原约，恢复只补一回，真删后仍退约`, async t => {
    const { home, boot, tick, pending, book } = fixture(t),
      chatsHome = path.join(home, "对话"),
      marker = path.join(chatsHome, "删除记录.json"),
      { exists, routes } = createChats({ chatsHome: () => chatsHome, route: handle => handle }),
      call = boot(start, exists),
      timer = call("set", { to: "c", due: start + 100, every: 1000 }),
      { file } = await routes["POST /api/chats/save"]({ conversation: { id: timer.to }, savedAt: start });
    const chatFile = path.join(chatsHome, file),
      original = fs.readFileSync(chatFile);
    // 新保存已落盘、旧删除记录尚未撤去时，必须比较对话的保存时间。
    if (target === "对话保存时间") fs.writeFileSync(marker, JSON.stringify({ deleted: { [timer.to]: start - 1 } }));
    else fs.writeFileSync(marker, JSON.stringify({ deleted: { other: start } }));
    const [method, failingPath] =
      target === "对话目录" ? ["readdirSync", chatsHome] : target === "删除记录" ? ["readFileSync", marker] : ["openSync", chatFile];
    const read = fs[method],
      attempts = [];
    t.mock.method(fs, method, (file, ...args) => {
      if (file === failingPath) {
        attempts.push(Date.now());
        if (attempts.length === 1) throw Object.assign(Error("模拟读取失败"), { code: "EIO" });
      }
      return read(file, ...args);
    });

    tick(100);
    assert.deepEqual(attempts, [timer.due]);
    assert.deepEqual(book().timers, [timer], "读不到不等于已删除，约簿须保留原到点");
    assert.deepEqual(call("list").timers, [timer]);
    assert.deepEqual(pending(), []);
    tick(retry - 1);
    assert.deepEqual(attempts, [timer.due], "沿现有退避重试，不忙等");
    tick(1);
    assert.deepEqual(attempts, [timer.due, timer.due + retry]);
    const notices = pending();
    assert.equal(notices.length, 1);
    const [notice] = notices;
    assert.equal(notice.timer.due, timer.due);
    assert.equal(notice.timer.late, retry);
    assert.equal(notice.timer.next, timer.due + 6000);
    assert.deepEqual(book().timers, [{ ...timer, due: notice.timer.next }]);
    assert.deepEqual(call("take", { ids: [notice.id, notice.id] }).fired, [notice]);
    call("ack", { ids: [notice.id] });
    assert.deepEqual(pending(), []);

    assert.deepEqual(await routes["POST /api/chats/delete"]({ id: timer.to }), { removed: 1 });
    // 留一份早于删除的副本，模拟墓碑已提交、正文没能清干净。
    if (target === "对话保存时间") fs.writeFileSync(chatFile, original);
    tick(notice.timer.next - Date.now());
    assert.deepEqual(book().timers, []);
    assert.deepEqual(pending(), []);
  });

for (const claimed of [false, true])
  test(`投递成功但约簿保存失败：重启不重投${claimed ? "已经认领" : "尚未认领"}的那一回`, t => {
    const { boot, tick, pending, book, bookFile, names } = fixture(t);
    let call = boot();
    const timer = call("set", { to: "c", due: start + 100, every: 20000 });
    const later = call("set", { to: "c", due: start + 200 });
    const rename = fs.renameSync;
    let blocked = true;
    t.mock.method(fs, "renameSync", (from, to) => {
      if (blocked && to === bookFile) throw fault();
      return rename(from, to);
    });
    tick(100);
    const [first] = pending();
    assert.equal(first.timer.next, timer.due + timer.every);
    assert.deepEqual(book().timers, [timer, later]);
    const next = { ...timer, due: first.timer.next };
    assert.deepEqual(call("list").timers, [next, later]);
    if (claimed) {
      assert.deepEqual(call("take", { ids: [first.id, first.id] }).fired, [first]);
      call("ack", { ids: [first.id] });
      assert.deepEqual(pending(), []);
      assert.deepEqual(names(), [`${first.id}.json.taken`]);
    }
    // 约簿仍写不成，后续独立的约也能进收件箱。
    tick(100);
    const second = pending().find(item => item.timer.id === later.id);
    assert.ok(second);
    assert.deepEqual(call("list").timers, [next]);
    assert.deepEqual(call("cancel", { id: later.id }), { found: false });
    blocked = false;
    call = boot(Date.now()); // 丢掉内存状态与排期，只读回临时目录里的约簿及收件。
    assert.deepEqual(call("list").timers, [next]);
    tick(1);
    assert.deepEqual(
      pending().sort((a, b) => a.at - b.at),
      claimed ? [second] : [first, second]
    );
    assert.deepEqual(book().timers, [{ ...timer, due: first.timer.next }]);
    assert.ok(names().every(name => !name.endsWith(".taken")));
    assert.deepEqual(call("take", { ids: [first.id] }).fired, claimed ? [] : [first]);
    if (!claimed) call("ack", { ids: [first.id] });
    assert.deepEqual(call("take", { ids: [second.id] }).fired, [second]);
    call("ack", { ids: [second.id] });
    tick(first.timer.next - Date.now());
    assert.equal(pending().length, 1);
    assert.equal(pending()[0].timer.due, first.timer.next);
    assert.notEqual(pending()[0].id, first.id);
  });

test("周期回执已认领、写簿跨过数个周期：先按原回执续排，其后迟到的只补一回", t => {
  const { boot, tick, pending, book, bookFile } = fixture(t),
    call = boot(),
    timer = call("set", { to: "c", due: start + 100, every: 1000 });
  const rename = fs.renameSync;
  let blocked = true;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (blocked && to === bookFile) throw fault();
    return rename(from, to);
  });
  tick(100);
  const [first] = pending();
  call("take", { ids: [first.id] });
  call("ack", { ids: [first.id] });
  tick(retry);
  assert.deepEqual(pending(), []);
  assert.equal(call("list").timers[0].due, first.timer.next);
  blocked = false;
  tick(retry);
  tick(1);
  const [second, ...extra] = pending();
  assert.deepEqual(extra, []);
  assert.equal(second.timer.due, first.timer.next);
  assert.equal(second.timer.next, timer.due + 11000);
  assert.equal(book().timers[0].due, second.timer.next);
});

for (const field of ["created", "to"])
  test(`重建约簿后复用编号和 due：${field} 不同仍是新的一回`, t => {
    const { boot, tick, pending, bookFile } = fixture(t);
    let call = boot();
    const due = start + 100,
      old = call("set", { to: "old", due });
    tick(100);
    const [first] = pending();
    fs.writeFileSync(bookFile, JSON.stringify({ seq: 0, timers: [] }));
    call = boot(field === "created" ? start + 1 : start);
    const timer = call("set", { to: field === "to" ? "new" : "old", due });
    assert.equal(timer.id, old.id);
    tick(due - Date.now());
    const second = pending().find(item => item.id !== first.id);
    assert.equal(pending().length, 2);
    assert.equal(second.to, timer.to);
    assert.equal(second.timer.due, due);
  });

test("设置和取消写簿失败：不消耗编号、不改变活排期，失败的取消仍会到点", t => {
  const { boot, tick, pending, book, bookFile } = fixture(t),
    call = boot(),
    timer = call("set", { to: "c", due: start + 100 });
  const rename = fs.renameSync;
  let blocked = true;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (blocked && to === bookFile) throw fault();
    return rename(from, to);
  });
  assert.throws(() => call("set", { to: "c", due: start + 50 }), /模拟原子替换失败/);
  assert.throws(() => call("cancel", { id: timer.id }), /模拟原子替换失败/);
  assert.deepEqual(call("list").timers, [timer]);
  assert.deepEqual(book().timers, [timer]);
  blocked = false;
  assert.equal(call("set", { to: "c", due: start + 1000 }).id, "t2");
  tick(100);
  assert.deepEqual(
    pending().map(item => item.timer.id),
    [timer.id]
  );
});

test("约簿损坏时不当成空簿覆盖，修好文件后可恢复使用", t => {
  const { boot, bookFile, tick } = fixture(t);
  const bad = "{bad json";
  fs.writeFileSync(bookFile, bad);
  const call = boot();
  assert.throws(() => call("list"), /约簿损坏/);
  assert.throws(() => call("set", { to: "c", due: start + 100 }), /约簿损坏/);
  assert.equal(fs.readFileSync(bookFile, "utf8"), bad, "损坏原件必须保留给人工恢复");
  fs.writeFileSync(bookFile, JSON.stringify({ seq: 0, timers: [] }));
  assert.deepEqual(call("list").timers, []);
  call("set", { to: "c", due: start + 100 });
  tick(100);
  assert.equal(call("take", { ids: [] }).fired.length, 0);
});

test("桥接读入正常约簿后被外部改坏，下一次保存也拒绝覆盖", t => {
  const { boot, bookFile } = fixture(t);
  const call = boot();
  call("set", { to: "c", due: start + 1000 });
  fs.writeFileSync(bookFile, "{truncated");
  assert.throws(() => call("set", { to: "c", due: start + 2000 }), /约簿损坏/);
  assert.equal(fs.readFileSync(bookFile, "utf8"), "{truncated");
  const restored = { seq: 10, timers: [{ id: "restored-id", to: "c", due: start + 4000 }] };
  fs.writeFileSync(bookFile, JSON.stringify(restored));
  assert.deepEqual(call("list").timers, restored.timers, "修复磁盘簿后应读取已恢复的排期");
  call("set", { to: "c", due: start + 5000 });
  assert.equal(JSON.parse(fs.readFileSync(bookFile, "utf8")).timers[0].id, "restored-id", "不得用旧缓存覆盖恢复出的约");
});

test("合法 JSON 但 timers 不是数组时也要保留损坏约簿", t => {
  const { boot, bookFile } = fixture(t);
  const invalid = JSON.stringify({ seq: 7, timers: { unexpected: true } });
  fs.writeFileSync(bookFile, invalid);
  const call = boot();
  assert.throws(() => call("list"), /约簿损坏/);
  assert.throws(() => call("cancel", { id: "t1" }), /约簿损坏/);
  assert.equal(fs.readFileSync(bookFile, "utf8"), invalid);
});

test("约簿损坏仍可领取已经投递的消息，并保留认领凭据直到约簿恢复", async t => {
  const { boot, bookFile, tick, pending, names } = fixture(t);
  const call = boot();
  call("set", { to: "c", due: start + 100, every: 1000 });
  tick(100);
  const [notice] = pending();
  assert.ok(notice);
  fs.writeFileSync(bookFile, "{broken");
  assert.throws(() => call("set", { to: "c", due: start + 2000 }), /约簿损坏/);
  const waited = await call("wait", {});
  assert.deepEqual(waited.fired, [notice], "约簿损坏时 wait 仍能读到落盘的通知");
  assert.deepEqual(call("take", { ids: [notice.id] }).fired, [notice]);
  call("ack", { ids: [notice.id] });
  assert.ok(names().includes(`${notice.id}.json.taken`), "簿损坏时不能丢弃可能用于去重的认领凭据");
  assert.equal(fs.readFileSync(bookFile, "utf8"), "{broken");
  // 恢复簿后重新核对，才可清理已退休的凭据。
  fs.writeFileSync(bookFile, JSON.stringify({ seq: 1, timers: [] }));
  assert.deepEqual(call("list").timers, []);
  assert.ok(!names().includes(`${notice.id}.json.taken`));
});

test("刚启动时约簿正常、随后无写操作直接损坏：领取仍保留去重凭据", t => {
  const { boot, bookFile, tick, pending, names } = fixture(t);
  const call = boot();
  call("set", { to: "c", due: start + 100, every: 1000 });
  tick(100);
  const [notice] = pending();
  fs.writeFileSync(bookFile, "{external damage");
  assert.deepEqual(call("take", { ids: [notice.id] }).fired, [notice]);
  call("ack", { ids: [notice.id] });
  assert.ok(names().includes(`${notice.id}.json.taken`), "旧内存簿不能决定已损坏约簿的回执是否可清");
});

test("约簿序号为畸形 JSON 对象时仍可领取已投递回报", t => {
  const { boot, bookFile, tick, pending, names } = fixture(t);
  const call = boot();
  call("set", { to: "c", due: start + 100, every: 1000 });
  tick(100);
  const [notice] = pending();
  const invalid = JSON.stringify({ seq: { toString: null }, timers: [] });
  fs.writeFileSync(bookFile, invalid);
  assert.deepEqual(call("take", { ids: [notice.id] }).fired, [notice]);
  call("ack", { ids: [notice.id] });
  assert.ok(names().includes(`${notice.id}.json.taken`));
  assert.deepEqual(call("take", { ids: [notice.id] }).fired, []);
  assert.throws(() => call("list"), /约簿损坏/);
  assert.equal(fs.readFileSync(bookFile, "utf8"), invalid);
  fs.writeFileSync(bookFile, JSON.stringify({ seq: 1, timers: [] }));
  assert.deepEqual(call("list").timers, []);
  assert.ok(!names().includes(`${notice.id}.json.taken`));
});

test("到点回报未写完就断线：原件仍在，下一页可重新认领", t => {
  const { boot, tick, pending } = fixture(t),
    call = boot();
  call("set", { to: "c", due: start + 100 });
  tick(100);
  const [notice] = pending();
  assert.deepEqual(call("take", { ids: [notice.id] }, "close").fired, [notice]);
  assert.deepEqual(pending(), [notice]);
  assert.deepEqual(call("take", { ids: [notice.id] }).fired, [notice]);
  assert.deepEqual(pending(), [notice], "响应写完但页面还未落盘，原件仍在");
  call("ack", { ids: [notice.id] });
  assert.deepEqual(pending(), []);
});

test("页面确认落盘、认领凭据暂时写不成：不重复递送，修复后自动补记", t => {
  const { boot, tick, pending, names } = fixture(t),
    call = boot();
  call("set", { to: "c", due: start + 100 });
  tick(100);
  const [notice] = pending();
  const rename = fs.renameSync;
  let blocked = true;
  t.mock.method(fs, "renameSync", (from, to) => {
    if (blocked && String(to).endsWith(".taken")) throw fault();
    return rename(from, to);
  });
  assert.deepEqual(call("take", { ids: [notice.id] }).fired, [notice]);
  call("ack", { ids: [notice.id] });
  assert.deepEqual(pending(), [notice]);
  assert.deepEqual(call("take", { ids: [notice.id] }).fired, []);
  tick(retry);
  assert.deepEqual(call("take", { ids: [notice.id] }).fired, []);
  blocked = false;
  tick(retry);
  assert.deepEqual(names(), []);
  assert.deepEqual(call("take", { ids: [notice.id] }).fired, []);
});
