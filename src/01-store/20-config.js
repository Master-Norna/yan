// 言 · 本地存储 · 配置：配置.json 的读写与三方合并（几个浏览器共用一份）
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
let configSaveTimer = null,
  configSyncedAt = 0;
// ---------- 配置.json ----------
// 改动后一秒内写一次（含 API Key：这是自己机器上的文件，几个浏览器共用一套模型配置靠的就是它；导出的备份仍不含）。
// 几个浏览器共用一份，靠的是「基准」：记着上次与磁盘对齐时的那一份（configBase，连同它在磁盘上的时间戳 configSyncedAt）。
// 写的时候带上这个时间戳，磁盘上若已有别处写过的更新的一份，桥接不写、把那份交回来；这边就按基准做三方合并——
// 自己改过的取自己的，没改的取对方的——再写一次。基准记在 localStorage 里，关了页面再开也接得上
const CONFIG_BASE_KEY = "yan-config-base",
  CONFIG_SENT_KEY = "yan-config-sent";
let configBase = "",
  configBaseHash = "",
  // 开页时读到的正文记着「写它时的基准指纹」与「还有没有未确认的改动」；与眼前的基准对不上，
  // 这份正文就不算本页的编辑（见 restoreConfigBase 与 reconcileConfig）
  configCacheMismatch = false,
  metaCacheBase = "",
  metaCacheRecorded = false,
  // 开页时那份正文（hydrateStore 记）：别页在开页期间推进了基准时，它就是本页这份正文的出发点
  metaBootText = "",
  configSaving = false,
  configSaveTask = Promise.resolve(),
  configSaveAgain = false,
  configSaveFailures = 0;
// 发出去的几份（按 savedAt 记，连同那时这边花了多少墨）：写进了磁盘却没听到回音——超时、页面关了——下回读到的「别处的新版」
// 其实是自己这份，认出来先作基准再比，不然三方合并把自己的改动当成对方的再算一遍
const sentConfigs = new Map();
function rememberSentConfig(savedAt, meta, spent = Object.fromEntries(spentHere)) {
  sentConfigs.set(savedAt, { meta, spent });
  for (const key of sentConfigs.keys()) if (sentConfigs.size > 8) sentConfigs.delete(key);
}
// 用量不靠基准相减：这边花了多少、其中多少已确认写进磁盘，按模型各记一个累计数，合并时取磁盘上的、加上还没确认的那一截。
// 基准一旦认错（回音丢了、页面关了），相减会把自己花的整份当成对方的再加一遍、一回翻一倍；这样顶多把没确认的那一截多记一回
const spentHere = new Map(),
  spentSettled = new Map();
// 根变了，同步会话随之重开：锁、基准、重试与未确认用量都只属于原来那一处。
// 已拷过去的沿用页面上的完整配置再写一遍，认已有数据的以那边为准，不能跨根结算上一回的回音。
function resetConfigSync() {
  clearTimeout(configSaveTimer);
  configSaveTimer = null;
  configBase = "";
  configBaseHash = "";
  configCacheMismatch = false;
  configSyncedAt = 0;
  configSaving = configSaveAgain = false;
  configSaveTask = Promise.resolve();
  configSaveFailures = 0;
  sentConfigs.clear();
  spentHere.clear();
  spentSettled.clear();
}
function noteSpend(id, amount) {
  spentHere.set(id, (spentHere.get(id) || 0) + amount);
}
function unsettledSpend(id) {
  return Math.max(0, (spentHere.get(id) || 0) - (spentSettled.get(id) || 0));
}
// 某次写入落了盘：它带着的那些都算确认了（之后谁再写，都是在它之上合并的）
function settleSpend(spent) {
  for (const [id, amount] of Object.entries(spent || {})) spentSettled.set(id, Math.max(spentSettled.get(id) || 0, Number(amount) || 0));
}
function rememberConfigBase(meta, savedAt) {
  configBase = meta;
  configBaseHash = hashText(meta);
  // 这次认下的基准就是本页此刻的配置时，没有未确认的改动了；合并后仍多出来的仍算改过（随后会写回）
  metaDirty = JSON.stringify(metaOf()) !== String(meta);
  configSyncedAt = savedAt;
  try {
    localStorage.setItem(CONFIG_BASE_KEY, JSON.stringify({ root: bootstrap.store?.root || "", savedAt, meta }));
  } catch {}
  // 正文旁记的基准指纹与 dirty 跟着更新：不然关了页面再开，会拿旧指针去对新的基准
  writeMeta({ disk: false });
}
// 取回记着的基准：必须是同一个存储根的
function restoreConfigBase() {
  if (configBase) return;
  try {
    const saved = JSON.parse(localStorage.getItem(CONFIG_BASE_KEY) || "null");
    if (saved?.meta && saved.root === (bootstrap.store?.root || "")) {
      const meta = JSON.parse(saved.meta);
      if (!meta || !meta.settings || typeof meta.settings !== "object" || !Array.isArray(meta.profiles)) return;
      configBase = String(saved.meta);
      configBaseHash = hashText(configBase);
      configSyncedAt = Math.max(configSyncedAt, Number(saved.savedAt) || 0);
    }
    // 上回离页时还没确认的：没等到回音的几份，与还没确认落盘的墨
    const sent = JSON.parse(localStorage.getItem(CONFIG_SENT_KEY) || "null");
    if (sent?.root === (bootstrap.store?.root || "")) {
      for (const [id, amount] of Object.entries(sent.unsettled || {})) noteSpend(id, Number(amount) || 0);
      for (const item of Array.isArray(sent.items) ? sent.items : [])
        if (item?.meta) rememberSentConfig(Number(item.savedAt) || 0, String(item.meta), item.spent || {});
    }
  } catch {}
  // 正文与基准分键存，读取可能不是一对：正文没改过（上次写下后已确认落盘），或它记的基准指纹
  // 不是眼前这份（别页在开页期间更新过基准、或正文已被别页的替换）——都不算本页基于眼前基准的编辑。
  // 旧版缓存没有这个标记（metaCacheRecorded 假）时照旧判，不让升级那一回丢编辑。
  configCacheMismatch =
    metaCacheRecorded && configBaseHash !== "" && (!metaDirty || (metaCacheBase !== "" && metaCacheBase !== configBaseHash));
}
// 页面要关：还没确认的记进 localStorage，下回开页认得出磁盘上那份是自己写的、也不丢这几笔墨。
// 累计数换成相对已确认的那一截，下回从零记起
function keepSentConfigs() {
  const relative = spent =>
    Object.fromEntries(Object.entries(spent).map(([id, amount]) => [id, Math.max(0, amount - (spentSettled.get(id) || 0))]));
  const items = [...sentConfigs]
      .filter(([savedAt]) => savedAt > configSyncedAt)
      .map(([savedAt, sent]) => ({ savedAt, meta: sent.meta, spent: relative(sent.spent) })),
    unsettled = Object.fromEntries([...spentHere.keys()].map(id => [id, unsettledSpend(id)]).filter(([, amount]) => amount > 0));
  try {
    if (items.length || Object.keys(unsettled).length)
      localStorage.setItem(CONFIG_SENT_KEY, JSON.stringify({ root: bootstrap.store?.root || "", items, unsettled }));
    else localStorage.removeItem(CONFIG_SENT_KEY);
  } catch {}
}
function scheduleConfigSave() {
  clearTimeout(configSaveTimer);
  configSaveTimer = setTimeout(saveConfigNow, 1000);
}
// 换位置前把此刻的配置写稳。等待期间继续改的也一并落下；写不成就留在原处，不能让刚改的设置只存在旧页内存里。
async function settleConfig() {
  const scope = bootstrap.store;
  do {
    await saveConfigNow();
    if (bootstrap.store !== scope) throw Error("存储位置已变化，请刷新页面后重试");
    if (configSaveFailures) throw Error("配置尚未写入存储目录，稍后再换位置");
  } while (JSON.stringify(metaOf()) !== configBase);
}
/** @param {{ force?: boolean }} [options] force：不比时间戳，这边就是定论（头一回立根、以浏览器为准的导入） */
function saveConfigNow({ force = false } = {}) {
  clearTimeout(configSaveTimer);
  configSaveTimer = null;
  // 上一次还在路上：等它回来再写这一次，免得两次互相比时间戳
  if (configSaving && !unloading) {
    configSaveAgain = true;
    return configSaveTask;
  }
  const scope = bootstrap.store,
    meta = JSON.stringify(metaOf()),
    spent = Object.fromEntries(spentHere),
    savedAt = Math.max(Date.now(), configSyncedAt + 1),
    body = `{"root":${JSON.stringify(scope?.root || "")},"config":${meta},"savedAt":${savedAt}${force ? "" : `,"base":${configSyncedAt}`}}`;
  configSaving = true;
  rememberSentConfig(savedAt, meta, spent);
  // 页面要关时用 keepalive 送出去（浏览器只给它 64 KB 的余地；配置一般远小于此，超了就随它去，下次开页再推）
  configSaveTask = fetch(`/api/store/config/save`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: unloading && body.length < 60000,
    signal: unloading ? undefined : AbortSignal.timeout(20000)
  })
    .then(async response => {
      // 桥接回了 200 但正文不是 JSON（写了一半、被截断）：原先当空对象、照旧算存住了。
      // 单列一句，免得 SyntaxError 的英文原文冒到界面上
      const data = await response.json().catch(() => null);
      if (bootstrap.store !== scope) return;
      if (response.ok && !data) throw Error(t("桥接的回执读不出"));
      if (response.status === 409 && data?.config) return reconcileConfig(data.config, Number(data.savedAt) || 0);
      if (!response.ok) throw Error(data?.error || t`请求失败（${response.status}）`);
      configSaveFailures = 0;
      // 路上已从别处认过更新的一份（对齐时认出了这份，或已合并了更新的）：基准不往回退
      const written = Number(data.savedAt) || savedAt;
      if (written > configSyncedAt) rememberConfigBase(meta, written);
      settleSpend(spent);
    })
    .catch(error => {
      if (unloading || bootstrap.store !== scope) return;
      if (!configSaveFailures)
        toast(
          bridgeTimedOut(error)
            ? t("本机桥接响应超时，配置仍在本页，稍后自动重试")
            : t`配置尚未写入存储目录，稍后重试：${String(error.message || error).slice(0, 60)}`
        );
      configSaveFailures += 1;
      clearTimeout(configSaveTimer);
      configSaveTimer = setTimeout(saveConfigNow, Math.min(5000 * 2 ** Math.min(configSaveFailures - 1, 4), 60000));
    })
    .finally(() => {
      if (bootstrap.store !== scope) return;
      configSaving = false;
      if (configSaveAgain) {
        configSaveAgain = false;
        return saveConfigNow();
      }
    });
  return configSaveTask;
}
// 立刻把配置写下去、等它落定（记忆要当场知道那一类是否被别处改过，见 15-tools/40-memory.js 的 remember）。
// 回 true 才算真写进了存储目录；写不成（桥接不在、超时）留给退避重试，回 false——那时判不了冲突，也不拦这一步
async function flushConfig() {
  const scope = bootstrap.store;
  clearTimeout(configSaveTimer);
  configSaveTimer = null;
  for (let i = 0; i < 4; i++) {
    try {
      await saveConfigNow();
    } catch {
      return false; // 写不成：判不了冲突，也不拦这一步
    }
    if (bootstrap.store !== scope) return false;
    if (!configSaving && !configSaveAgain) return !configSaveFailures;
  }
  return false;
}
// 磁盘上有一份配置：与这边对一对。磁盘上的不比基准新——这边改过就写下去；磁盘上的更新、这边没改过——换进来；
// 两边都改过——三方合并后换进来，再写回去
function reconcileConfig(config, savedAt) {
  // 磁盘上那份正是自己发出的（时间戳对得上、内容一字不差——桥接原样存、原样交回）：先认它作基准
  const own = sentConfigs.get(savedAt);
  if (own && JSON.stringify(config) === own.meta) {
    settleSpend(own.spent);
    if (savedAt > configSyncedAt) rememberConfigBase(own.meta, savedAt);
    // 磁盘上正是自己发出的那份：正文的出发点就是它，不必再判缓存与基准是否配套
    configCacheMismatch = false;
  }
  // 基准丢了就无法判断本地缓存的默认值是不是用户刚改的。磁盘是正本；只补入本地独有的记录，
  // 再以磁盘为基准写回，免得把已装工具、模型等配置退回默认值。
  if (!configBase) return mergeUnbasedConfig(config, savedAt);
  // 正文不是对着眼前这份基准写的（见 restoreConfigBase）。本页开页之后自己改过的，拿开页那份正文
  // 作基准做三方合并——它就是这份正文的出发点，两边的改动都保得住；没动过的，磁盘是正本，直接换进来。
  // 正在写的另有回执要认，交给下面的常规路径。
  if (configCacheMismatch) {
    configCacheMismatch = false;
    if (!configSaving) {
      const mineNow = JSON.stringify(metaOf());
      if (metaBootText && mineNow !== metaBootText) {
        const theirs3 = metaOf(normalizeStoreData({ ...config, conversations: [] })),
          editing = editingMemoryCategory();
        adoptConfig(
          mergeConfig3(JSON.parse(metaBootText), JSON.parse(mineNow), theirs3, unsettledSpend, editing ? new Set([editing]) : null),
          savedAt,
          JSON.stringify(theirs3)
        );
        saveConfigNow();
        return;
      }
      return adoptConfig(config, savedAt);
    }
  }
  const mine = JSON.stringify(metaOf()),
    changed = mine !== configBase;
  if (savedAt <= configSyncedAt) {
    if (changed) saveConfigNow();
    return;
  }
  if (!changed) return adoptConfig(config, savedAt);
  const theirs = metaOf(normalizeStoreData({ ...config, conversations: [] }));
  // 设置页里正编着哪一类记忆，那一类就留本页的（别处也改过时也不拿磁盘那份冲掉正在打的字）
  const editing = editingMemoryCategory();
  adoptConfig(
    mergeConfig3(JSON.parse(configBase), JSON.parse(mine), theirs, unsettledSpend, editing ? new Set([editing]) : null),
    savedAt,
    JSON.stringify(theirs)
  );
  saveConfigNow();
}
// 记忆一类一份，按类名合（见 11-memory.js）：旧版同类几条、删后重建，id 都对不上，按 id 比会当成两回事。
// 两边都动过同一类时不默默取本地：磁盘上的那份留作正本，把冲突记下来交回 remember 重写（见 takeMemoryClash）。
// 这与别处的合并取舍不同——记忆是主模型按「本答读到的那一版」整类改写的，本地压过对方就是拿旧认识盖掉新事实。
/** @param {MemoryItem[]} [base] @param {MemoryItem[]} [mine] @param {MemoryItem[]} [theirs] @param {Set<string>|null} [keep] 人在设置页正编着的那一类 */
function mergeMemoryItems(base, mine, theirs, keep = null) {
  const index = list => new Map((Array.isArray(list) ? list : []).filter(item => item?.category).map(item => [item.category, item])),
    same = (a, b) => JSON.stringify(a) === JSON.stringify(b),
    B = index(base),
    M = index(mine),
    T = index(theirs),
    out = new Map(T);
  for (const category of new Set([...B.keys(), ...M.keys(), ...T.keys()])) {
    const bv = B.get(category),
      mv = M.get(category),
      tv = T.get(category);
    if (same(mv, bv)) continue; // 自己没动：磁盘上的照旧（改过、删了都算）
    if (same(tv, bv)) {
      // 只有自己动了
      if (mv) out.set(category, mv);
      else out.delete(category);
      continue;
    }
    if (!mv && !tv) {
      out.delete(category); // 两边都删了：不是冲突
      continue;
    }
    // 设置页里正编着这一类：人正打的字留着，别拿磁盘那份冲掉（重画会把输入框连同打的字一起没了）。
    // 换完说一声，由 adoptConfig 那头的 toast 说
    if (keep?.has(category)) {
      if (mv) out.set(category, mv);
      else out.delete(category);
      if (!memoryKept.includes(category)) memoryKept.push(category);
      continue;
    }
    // 两边都动过同一类而改的不一样：磁盘上的留着，冲突交回这一答重写
    noteMemoryClash(category, tv);
    if (tv) out.set(category, tv);
    else out.delete(category);
  }
  const order = [...new Set([...T.keys(), ...M.keys()])];
  return order.map(category => out.get(category)).filter(Boolean);
}
// 这一答正要写的那几类（remember 记下的）：落盘时若发现别处也改过，记下磁盘上的正文，交回模型重写。
// 只回报这一答真要写的那几类——别处之间的冲突不该算到这一步头上
const pendingMemoryWrites = new Set(),
  memoryClashes = new Map();
// 这一回合并里，因人在设置页正编着而保住了本页的那几类：换完提一句（见 adoptConfig）
let memoryKept = [];
/** @param {string} category */
function notePendingMemory(category) {
  pendingMemoryWrites.add(category);
}
/** @param {string} category @param {MemoryItem | undefined} item 磁盘上的那一份；已删即 undefined */
function noteMemoryClash(category, item) {
  if (!pendingMemoryWrites.has(category)) return;
  memoryClashes.set(category, item ? String(item.text || "") : "");
}
// 取走这一类的冲突（没有即 null），连同这一问的待写记号一并销掉
/** @param {string} category @returns {string | null} */
function takeMemoryClash(category) {
  pendingMemoryWrites.delete(category);
  if (!memoryClashes.has(category)) return null;
  const text = /** @type {string} */ (memoryClashes.get(category));
  memoryClashes.delete(category);
  return text;
}
// 三方合并：base 是上次对齐时的那份。同一样东西，自己没动过的取对方的，自己动过的取自己的；
// 模型、卷宗按 id 逐件比，记忆按类名比，设置与草稿按键逐项比；用量取对方的、加上这边还没确认写下的（unsettled，缺省按基准相减），不互相抹掉
function mergeConfig3(base, mine, theirs, unsettled = null, keepMemory = null) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const keyed = (b, m, t, pick = (bv, mv, tv) => (same(mv, bv) ? tv : mv)) => {
    b ||= {};
    m ||= {};
    t ||= {};
    const out = {};
    for (const key of new Set([...Object.keys(t), ...Object.keys(m), ...Object.keys(b)])) {
      const inB = key in b,
        inM = key in m,
        inT = key in t;
      if (inM && inT) out[key] = pick(b[key], m[key], t[key]);
      else if (inM && (!inB || !same(b[key], m[key])))
        out[key] = m[key]; // 自己新加的，或对方删了而自己又改过的
      else if (inT && (!inB || !same(b[key], t[key]))) out[key] = t[key]; // 对方新加的，或自己删了而对方又改过的
    }
    return out;
  };
  const byId = (b, m, t, pick) => {
    const index = list => new Map((Array.isArray(list) ? list : []).filter(item => item?.id).map(item => [item.id, item]));
    const merged = keyed(Object.fromEntries(index(b)), Object.fromEntries(index(m)), Object.fromEntries(index(t)), pick);
    // 顺序：对方的在前（它的排序为准），自己新加的接在后面
    const order = [...index(t).keys(), ...index(m).keys()];
    return [...new Set(order)].filter(id => id in merged).map(id => merged[id]);
  };
  const mergeProfile = (b, m, t) => {
    if (same(m, b)) return t;
    const out = keyed(b, m, t);
    // 用量两边各自往上加：合并时把两边新花的都记上（额度改过的一边会把用量清零，那时按合并的结果算）
    if (b && same(m.quota, b.quota) && same(t.quota, b.quota)) {
      const mineNew = unsettled ? unsettled(m.id) : Number(m.usedTokens || 0) - Number(b.usedTokens || 0);
      out.usedTokens = Math.max(0, Number(t.usedTokens || 0) + mineNew);
    }
    return out;
  };
  const baseSettings = base.settings || {},
    mineSettings = mine.settings || {},
    theirSettings = theirs.settings || {},
    settings = keyed(baseSettings, mineSettings, theirSettings),
    has = key => key in baseSettings || key in mineSettings || key in theirSettings;
  if (has("presets"))
    settings.presets = byId(baseSettings.presets, mineSettings.presets, theirSettings.presets, (b, m, t) => keyed(b, m, t));
  if (has("groups")) settings.groups = byId(baseSettings.groups, mineSettings.groups, theirSettings.groups, (b, m, t) => keyed(b, m, t));
  if (has("mcpServers")) settings.mcpServers = keyed(baseSettings.mcpServers, mineSettings.mcpServers, theirSettings.mcpServers);
  // 目录组的名字按键合并：两页各改一个目录，后写者不会把先写者的整份名字替掉（一页改回目录名＝删掉那个键，也照键传播）
  if (has("workdirNames")) settings.workdirNames = keyed(baseSettings.workdirNames, mineSettings.workdirNames, theirSettings.workdirNames);
  // 「哪一组停在原处」的时刻同样按键合并：两页各删不同组的一段，后写者不会把另一组的时刻抹掉。
  // 它是时间锚点，不是「最后选择的设置」：两边都动过同一组时取较晚的那一个，否则先删到 10:00 的那页再存一次，
  // 会把另一页 11:00 的值盖回去，组又往下掉（同键取本地值只适用于「最后一次选择即结果」的项）
  if (has("groupAt"))
    settings.groupAt = keyed(baseSettings.groupAt, mineSettings.groupAt, theirSettings.groupAt, (b, m, t) =>
      String(t) > String(m) ? t : m
    );
  if (has("env")) {
    const oldEnv = { ...defaultStore.settings.env, ...(baseSettings.env || {}) },
      myEnv = mineSettings.env || {},
      theirEnv = theirSettings.env || {};
    settings.env = keyed(oldEnv, myEnv, theirEnv);
    // 勾选清单按每一组的增删合并：两处各添一组，不会让后写者把先写者的整份清单替掉。
    const oldPacks = new Set(oldEnv.packs || []),
      myPacks = new Set(myEnv.packs || []),
      theirPacks = new Set(theirEnv.packs || []);
    settings.env.packs = [...new Set([...theirPacks, ...myPacks])].filter(id =>
      (myPacks.has(id) !== oldPacks.has(id) ? myPacks : theirPacks).has(id)
    );
  }
  // 专司两张卡与游目按一层字段合并。不是对象的旧值不能参与逐字段合并，也不能当作删掉整张卡。
  const settingObject = (value, fallback = {}) =>
    value === undefined ? {} : value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
  for (const key of ["dutyReview", "dutyImage", "stage"]) {
    if (!(key in settings)) continue;
    const old = settingObject(baseSettings[key]);
    settings[key] = keyed(old, settingObject(mineSettings[key], old), settingObject(theirSettings[key], old));
  }
  // 折起的目录按增删合并；畸形旧值用基准，不把读失败当成用户展开了整个列表。
  if (has("collapsedRepos")) {
    const repoList = (value, fallback = []) =>
        value === undefined ? [] : Array.isArray(value) ? value.filter(id => typeof id === "string") : fallback,
      old = repoList(baseSettings.collapsedRepos),
      oldRepos = new Set(old),
      myRepos = new Set(repoList(mineSettings.collapsedRepos, old)),
      theirRepos = new Set(repoList(theirSettings.collapsedRepos, old));
    settings.collapsedRepos = [...new Set([...theirRepos, ...myRepos])].filter(id =>
      (myRepos.has(id) !== oldRepos.has(id) ? myRepos : theirRepos).has(id)
    );
  }
  return {
    version: theirs.version ?? mine.version,
    settings,
    profiles: byId(base.profiles, mine.profiles, theirs.profiles, mergeProfile),
    memory: {
      items: mergeMemoryItems(base.memory?.items, mine.memory?.items, theirs.memory?.items, keepMemory)
    },
    drafts: keyed(base.drafts, mine.drafts, theirs.drafts)
  };
}
// 磁盘上的一份配置换进来：设置、模型、记忆、草稿；不动对话暂存和浏览器里的删除记号。
// base：记作基准的那一份（默认就是换进来的这份；合并时是对方那份，自己改的仍算「改过」，写下去之前丢不了）
function adoptConfig(config, savedAt, base = "", { preserveEditor = true } = {}) {
  const meta = normalizeStoreData({ ...config, conversations: [] });
  // 设置页里正编着哪一类记忆：编辑框的 input 监听攥着换配置前 store.memory 里的那个对象，
  // 而换进来的是解析出来的副本（同一类、另一份）。换完得把活的这个接回去，否则接着打的字
  // 落在脱了队的对象上、下一次存盘又抹掉。`!changed` 直接换进来与两边都改过三方合并，两条路都经过这里，
  // 所以接在这一处，不只补合并那条分支
  const editing = preserveEditor ? editingMemoryCategory() : null,
    live = editing ? store.memory?.items?.find(item => item.category === editing) : null;
  const trailChanged = store.settings.compactTrail !== meta.settings.compactTrail;
  store.settings = meta.settings;
  store.profiles = meta.profiles;
  store.memory = meta.memory;
  if (live) store.memory.items = store.memory.items.map(item => (item.category === editing ? live : item));
  store.drafts = meta.drafts;
  // 别页关掉后带过来的续稿也照样收成旧续稿
  void adoptOrphanTails();
  // 草稿也换进来了：旁注与主输入框各把眼前这一格对回配置（别的页面刚写的稿投进输入框；
  // 正打着字的不投，只把基准挪过去，此后离页、切对话都不再拿旧输入框去盖它）
  syncSideDraftInput();
  syncMainDraftInput();
  if (!profiles().some(p => p.id === store.settings.activeProfileId)) store.settings.activeProfileId = profiles()[0]?.id || "";
  metaRevision = Math.max(metaRevision, savedAt);
  const adopted = JSON.stringify(metaOf());
  rememberConfigBase(base || adopted, savedAt);
  metaHash = hashText(adopted);
  writeMeta({ disk: false });
  applyAppearance();
  if (trailChanged) refreshTrailAppearance();
  renderHeader();
  renderHistory();
  renderQuota();
  // 焦点在设置里的输入框时不重画：会把正打的字连同输入框一起冲掉（同 11-memory.js 的 refreshMemorySettings）
  if (!settingsInputFocused() && !$("#settingsModal").classList.contains("hidden")) renderSettings();
  if (memoryKept.length) {
    const names = memoryKept.map(category => `「${category}」`).join("");
    memoryKept = [];
    toast(t`${names}在别处也改过，这里留着你正在改的那一份`);
  }
}
// 这台浏览器头一回碰上这个存储根、两边又各有一套：并起来——同一 id 的以磁盘上的为准，这边独有的模型、分组、预设、MCP 服务、记忆和草稿补进去
function mergeConfig(config) {
  const disk = normalizeStoreData({ ...config, conversations: [] }),
    union = (theirs, mine) => [...theirs, ...mine.filter(item => !theirs.some(other => other.id === item.id))];
  store.settings = {
    ...store.settings,
    ...disk.settings,
    // 旧版磁盘配置根本没有「环境」项时，别让规范化补出的默认三组盖掉本地已有选择。
    env: config.settings?.env && typeof config.settings.env === "object" ? disk.settings.env : store.settings.env || disk.settings.env,
    presets: union(disk.settings.presets, store.settings.presets || []),
    groups: union(disk.settings.groups, store.settings.groups || []),
    mcpServers: { ...(store.settings.mcpServers || {}), ...(disk.settings.mcpServers || {}) }
  };
  store.profiles = union(disk.profiles, store.profiles);
  // 记忆按类名合：没有基准时，两边同名的整类正文由 normalizeMemory 依次接起（头一回碰上这个存储根，
  // 两处各自记下的东西都不该丢）；这一答正写的那几类例外——两边都有而正文不同就记下冲突交回重写，
  // 本地那一份不接上去，否则模型会把自己要改写的那一版和磁盘上的拼成一段
  for (const category of pendingMemoryWrites) {
    const diskItem = disk.memory.items.find(item => item.category === category),
      localItem = store.memory.items.find(item => item.category === category);
    if (diskItem && diskItem.text !== localItem?.text) noteMemoryClash(category, diskItem);
  }
  store.memory = normalizeMemory({
    items: [
      ...disk.memory.items,
      ...store.memory.items.filter(
        item =>
          !disk.memory.items.some(other => other.id === item.id) &&
          !(pendingMemoryWrites.has(item.category) && disk.memory.items.some(other => other.category === item.category))
      )
    ]
  });
  store.drafts = { ...store.drafts, ...disk.drafts };
  if (!profiles().some(p => p.id === store.settings.activeProfileId)) store.settings.activeProfileId = profiles()[0]?.id || "";
}
// 没有可用的共同基准（旧版缓存、浏览器只丢了基准、头一回碰到另一个存储根）时，
// 让磁盘上的设置优先，按 id 补入本地独有的记录；差集仍用时间戳保护后写。
function mergeUnbasedConfig(config, savedAt) {
  const disk = JSON.stringify(metaOf(normalizeStoreData({ ...config, conversations: [] })));
  mergeConfig(config);
  const merged = metaOf();
  adoptConfig(merged, savedAt, disk);
  if (JSON.stringify(metaOf()) !== disk) saveConfigNow();
}
const STORE_ROOT_KEY = "yan-store-root";
// 与 配置.json 对一次：开页接上桥接时、桥接断了又接上时、页面从后台切回来时。看两边谁新：
// 全新的浏览器取磁盘那份；灌进来的（没带版本标记的旧记录）以浏览器为准；这台浏览器头一回碰上这个根就合并；其余按时间戳，新的为准
async function syncConfigWithDisk() {
  const scope = bootstrap.store,
    info = scope || {};
  let met = "";
  try {
    met = localStorage.getItem(STORE_ROOT_KEY) || "";
  } catch {}
  // 桥接落在一个全新的根上，这台浏览器上回用的却是别处：多半是记位置的条子没了，说一声，免得以为数据丢了
  const strayed = info.fresh && met && met.toLowerCase() !== String(info.root || "").toLowerCase();
  try {
    const disk = await storeBridge("/api/store/config/load", {}, AbortSignal.timeout(20000));
    if (bootstrap.store !== scope) return;
    restoreConfigBase();
    if (!disk.config) {
      writeMeta({ disk: false });
      saveConfigNow({ force: true });
    } else if (freshBrowser) adoptConfig(disk.config, Number(disk.savedAt) || 0);
    else if (localSeeded || met !== (info.root || "")) mergeUnbasedConfig(disk.config, Number(disk.savedAt) || 0);
    else reconcileConfig(disk.config, Number(disk.savedAt) || 0);
    freshBrowser = localSeeded = false;
    try {
      localStorage.setItem(STORE_ROOT_KEY, info.root || "");
    } catch {}
    if (strayed) toast(t`存储落在了 ${pathTail(info.root || "")}，上回用的是 ${met}；在设置 → 通用的「存储位置」填回去即可`, 8000);
    followLanguage();
  } catch (error) {
    if (bootstrap.store !== scope) return;
    toast(t`配置未能与存储目录对齐：${String(error.message || error).slice(0, 60)}`);
  }
}
// 开页时对齐来的配置换了界面语言（这台浏览器头一回打开、存储里记着英文，或别处改过）：译文表只在开页时载得进来，
// 存下即重新载入一回。只在开页这一次跟：切回页面时再跟，就把正在作答的打断了。
// 重载过还没换过来（如直接打开 index.html 载不进译文表）就不再重载，免得来回转；换过来了即撤下记号，往后别处再改照样跟
function followLanguage() {
  const want = store.settings.language;
  if (!want || want === LANG) {
    try {
      sessionStorage.removeItem("yan-language-reload");
    } catch {}
    return;
  }
  try {
    if (sessionStorage.getItem("yan-language-reload") === want) return;
    sessionStorage.setItem("yan-language-reload", want);
  } catch {
    return;
  }
  saveStore();
  location.reload();
}
// 从后台切回来：另一个浏览器可能改过配置，与磁盘上的对一对（这边有没写下去的改动也不丢，见 reconcileConfig）
async function refreshConfigFromDisk() {
  if (configSaving) return;
  const scope = bootstrap.store;
  try {
    const disk = await storeBridge("/api/store/config/load", {}, AbortSignal.timeout(8000));
    if (bootstrap.store === scope && disk.config && !configSaving) reconcileConfig(disk.config, Number(disk.savedAt) || 0);
  } catch {}
}
