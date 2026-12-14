// 配置缓存：正文与合并基准分键存在 localStorage。开页时若正文不是本页基于眼前这份基准的编辑
// （上次写下后已确认落盘，或正文旁记的基准指纹对不上——别页在开页期间更新过），
// 就不能按「正文即编辑」写回旧值；磁盘是正本。本页真有未落盘的改动时，照旧三方合并。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

function makeStorage() {
  const data = new Map();
  return {
    getItem: key => (data.has(String(key)) ? data.get(String(key)) : null),
    setItem: (key, value) => void data.set(String(key), String(value)),
    removeItem: key => void data.delete(String(key)),
    key: index => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    }
  };
}

// 每一页就是一份新的闭包；共享同一个 localStorage 与假磁盘。tag 记下落盘了几次
function page(shared, disk, tag) {
  return load([
    "syncConfigWithDisk",
    "saveConfigNow",
    "metaOf",
    "hydrateStore",
    "restoreConfigBase",
    // 只换掉 IndexedDB：hydrateStore 走到 openStateDb 就退回来，前面那一段启动赋值照常执行
    "reload: () => { store = loadStore(); }",
    "seed: savedAt => { metaHash = hashText(JSON.stringify(metaOf())); configBase = JSON.stringify(metaOf()); configBaseHash = hashText(configBase); configSyncedAt = savedAt; metaDirty = false; localStorage.setItem('yan-store-root', 'R'); localStorage.setItem('yan-config-base', JSON.stringify({ root: 'R', savedAt, meta: configBase })); writeMeta({ disk: false }); }",
    "hydrate: () => hydrateStore()",
    "setTheme: value => { store.settings.theme = value; }",
    "setTrail: value => { store.settings.compactTrail = value; }",
    "markDirty: () => writeMeta({ disk: false })",
    "settings: () => store.settings",
    "cache: () => ({ dirty: metaDirty, mismatch: configCacheMismatch, tagged: metaCacheRecorded, base: metaCacheBase, boot: !!metaBootText, hash: metaHash, syncedAt: configSyncedAt })",
    "hashOf: () => hashText(JSON.stringify(metaOf()))",
    `setup: (ls, disk, tag) => {
      localStorage = ls;
      bootstrap = { store: { root: "R" } };
      openStateDb = async () => { throw Error("no IndexedDB"); };
      store.conversations = [];
      storeBridge = async () => ({ config: disk.value, savedAt: disk.savedAt });
      applyAppearance = refreshTrailAppearance = renderHeader = renderHistory = renderQuota = renderSettings = () => {};
      syncSideDraftInput = syncMainDraftInput = followLanguage = () => {};
      editingMemoryCategory = () => "";
      settingsInputFocused = () => false;
      toast = () => {};
      globalThis.fetch = async (_url, options) => {
        const body = JSON.parse(options.body);
        tag.count += 1;
        disk.value = body.config;
        disk.savedAt = body.savedAt;
        return new Response(JSON.stringify({ savedAt: body.savedAt }), { status: 200 });
      };
    }`
  ]);
}

test("开页慢的三页：别页已落盘的两笔改动不会被旧正文写回", async () => {
  const shared = makeStorage(),
    disk = { value: null, savedAt: 100 },
    tag = { count: 0 },
    seed = page(shared, disk, tag);
  seed.setup(shared, disk, tag);
  seed.reload();
  seed.seed(100);
  disk.value = JSON.parse(JSON.stringify(seed.metaOf()));

  // C 先开页：读到的是种子那份旧正文；启动尚未结束
  const late = page(shared, disk, tag);
  late.setup(shared, disk, tag);
  late.reload();
  await late.hydrate();
  assert.equal(late.settings().theme, "light");
  assert.equal(late.cache().tagged, true, JSON.stringify(late.cache()));
  assert.equal(late.cache().dirty, false, JSON.stringify(late.cache()));

  // A 改暗色并落盘，B 再改紧凑行迹并落盘
  const a = page(shared, disk, tag);
  a.setup(shared, disk, tag);
  a.reload();
  await a.syncConfigWithDisk();
  assert.equal(tag.count, 0, `对齐时不该写盘（${tag.count} 次）`);
  a.setTheme("dark");
  assert.equal(a.settings().theme, "dark", "setTheme 应改到本页 store");
  await a.saveConfigNow();
  const b = page(shared, disk, tag);
  b.setup(shared, disk, tag);
  b.reload();
  assert.equal(b.settings().theme, "dark", "B 开页应读到 A 落盘并写下的正文");
  await b.syncConfigWithDisk();
  b.setTrail(true);
  await b.saveConfigNow();
  assert.equal(disk.value.settings.theme, "dark", "A 的暗色已落盘");
  assert.equal(disk.value.settings.compactTrail, true);

  // C 这时才恢复基准并对照：正文不是本页的编辑，采用磁盘，不再写回旧值
  const before = tag.count;
  await late.syncConfigWithDisk();
  assert.equal(late.cache().syncedAt, disk.savedAt, JSON.stringify(late.cache()));
  assert.equal(tag.count, before, "旧正文不应再写回磁盘");
  assert.equal(late.settings().theme, "dark", JSON.stringify(late.cache()));
  assert.equal(late.settings().compactTrail, true);
  assert.equal(disk.value.settings.theme, "dark", "磁盘上的两笔改动都还在");
  assert.equal(disk.value.settings.compactTrail, true);
});

test("本页在开页期间真改了配置：仍按三方合并写回，不误丢", async () => {
  const shared = makeStorage(),
    disk = { value: null, savedAt: 100 },
    tag = { count: 0 },
    seed = page(shared, disk, tag);
  seed.setup(shared, disk, tag);
  seed.reload();
  seed.seed(100);
  disk.value = JSON.parse(JSON.stringify(seed.metaOf()));

  const mine = page(shared, disk, tag);
  mine.setup(shared, disk, tag);
  mine.reload();
  await mine.hydrate();
  mine.setTheme("dark");
  mine.markDirty();
  await mine.syncConfigWithDisk();
  assert.equal(mine.settings().theme, "dark", "本页的改动留着");
  assert.equal(mine.cache().dirty, true);
});

// 报告 04 的反面：本页在开页期间真的改了配置（还没落盘），别页这时又把基准推进了。
// 这一份正文就是本页的编辑，不能因为「正文旁的基准指纹对不上」就整份丢掉——那几笔会被静默丢弃。
test("本页改过、别页又推进了基准：本页的编辑不丢，别页的改动也合进来", async () => {
  const shared = makeStorage(),
    disk = { value: null, savedAt: 100 },
    tag = { count: 0 },
    seed = page(shared, disk, tag);
  seed.setup(shared, disk, tag);
  seed.reload();
  seed.seed(100);
  disk.value = JSON.parse(JSON.stringify(seed.metaOf()));

  // A 先开页（与种子对齐）
  const a = page(shared, disk, tag);
  a.setup(shared, disk, tag);
  a.reload();
  await a.syncConfigWithDisk();
  assert.equal(tag.count, 0, `对齐时不该写盘（${tag.count} 次）`);

  // C 这时开页读到种子那份，随即在设置里改了主题（还没落盘）
  const late = page(shared, disk, tag);
  late.setup(shared, disk, tag);
  late.reload();
  await late.hydrate();
  late.setTheme("dark");
  late.markDirty();
  assert.equal(late.cache().dirty, true, JSON.stringify(late.cache()));

  // A 改了紧凑行迹并落盘：基准推进到新那一份
  a.setTrail(true);
  await a.saveConfigNow();
  assert.equal(disk.value.settings.compactTrail, true);
  assert.equal(disk.value.settings.theme, "light", "磁盘上还没有 C 的暗色");

  // C 这时才恢复基准并对照
  await late.syncConfigWithDisk();
  assert.equal(late.cache().mismatch, false, JSON.stringify(late.cache()));
  assert.equal(late.settings().theme, "dark", "本页没落盘的那一笔还在");
  assert.equal(late.settings().compactTrail, true, "别页的改动也合进来");
  assert.equal(disk.value.settings.theme, "dark", "合并后写回磁盘");
  assert.equal(disk.value.settings.compactTrail, true);
});

// 开页时记下正文旁写的「还有未确认的改动」与正文指纹：前三条用例里 dirty 初值恰好是 false，
// hash 也没有断言，生产启动漏赋这两项仍会绿。这一条把两样都读进来再断言
test("开页时把未确认改动与正文指纹一并读进来", async () => {
  const shared = makeStorage(),
    disk = { value: null, savedAt: 100 },
    tag = { count: 0 },
    seed = page(shared, disk, tag);
  seed.setup(shared, disk, tag);
  seed.reload();
  seed.seed(100);
  const raw = JSON.parse(shared.getItem("yan-chat-v1"));
  raw.__yanStorage.dirty = true;
  shared.setItem("yan-chat-v1", JSON.stringify(raw));
  const late = page(shared, disk, tag);
  late.setup(shared, disk, tag);
  late.reload();
  await late.hydrate();
  assert.equal(late.cache().dirty, true, "正文旁记着未确认的改动");
  assert.equal(late.cache().hash, late.hashOf(), "指纹取自同一份正文");
  // 指纹是开页那一刻的：此后页面自己改了配置，现算的指纹会变，metaHash 不该跟着漂
  const bootHash = late.cache().hash;
  late.setTheme("dark");
  assert.equal(late.cache().hash, bootHash, "开页记下的指纹不随页面改动漂");
  assert.notEqual(late.hashOf(), bootHash, "正文已变，现算的指纹应跟着变");
});

// 正文旁的基准指纹与眼前这份对不上（别页在开页期间推进过基准）：restoreConfigBase 要把
// configCacheMismatch 置真，syncConfigWithDisk 才走「采用磁盘」那一支，不拿旧正文写回
test("开页时基准指纹对不上：认得出不是本页的编辑", async () => {
  const shared = makeStorage(),
    disk = { value: null, savedAt: 100 },
    tag = { count: 0 },
    seed = page(shared, disk, tag);
  seed.setup(shared, disk, tag);
  seed.reload();
  seed.seed(100);
  disk.value = JSON.parse(JSON.stringify(seed.metaOf()));
  const raw = JSON.parse(shared.getItem("yan-chat-v1"));
  raw.__yanStorage.base = "h0";
  raw.__yanStorage.dirty = true;
  shared.setItem("yan-chat-v1", JSON.stringify(raw));
  const late = page(shared, disk, tag);
  late.setup(shared, disk, tag);
  late.reload();
  await late.hydrate();
  late.restoreConfigBase();
  assert.equal(late.cache().mismatch, true, JSON.stringify(late.cache()));
});
