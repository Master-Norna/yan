// 言 · 桥接的检查点：一答头一回动手改本地文件之前，把它的目录此刻的样子记下来，日后可整个退回到那一刻。
// 由 server.js 装配：require("./server/checkpoints.js")({ home, skip, deleted })。不靠 git（目录不必是仓库，本机也不必装 git），自己存：
//   检查点/<目录短码>/对象/ab/cdef…   文件内容按 SHA-1 存一份（同样的内容只存一回），目录也是一件对象：按名排好的 [类, 名, 哈希, 大小]
//   检查点/<目录短码>/册/<对话>~<答>.json  一答一张：目录与那一刻的根对象。没变的子目录哈希不变、对象共用，一张册只几十字节
//   检查点/<目录短码>/索引.json         上回见过的 路径 → [大小, 修改时刻, 哈希]：大小、时刻都没变的不重读，第二回起只读变了的
// 不进的：列目录、检索也不钻的那几类（node_modules、.git、dist……，见 work/paths.js 的 WORK_SKIP），.gitignore 里写了的，链接，
// 存储根本身（工作目录把它包在里面时）；.git/info/exclude 与 .gitignore 同样认。读不了的文件（被占着）记一笔「不明」，退回时不动它——不能因为没读到就当它不该在。
// 忽略的也记一笔「不明」：这一答可能改了忽略规则，那一刻忽略的（.env、数据集）此刻露了出来，它们没进快照也恢复不了，不能当这一答新加的删掉。
// 只一件例外：.yan/ 里的图（见 work/paths.js 的 INTENT_PATH）。仓库的 .gitignore 多写着 .yan/，可图是任务状态，
// 退回代码时它得跟着退（10-31 定）；若 .yan/ 整棵被忽略，只下去收图，其他内容不进快照。改名前的 .yan/意.json 照收
// 只管目录里的文件：指令写到目录之外的、MCP 改的远端，都退不了
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { pipeline } = require("node:stream/promises");
const { debugWarn } = require("./debug.js");
const { Transform } = require("node:stream");
const { jsonRoute, errorText, writeAtomic, readJsonFile, fileHash } = require("./http.js");
const { WORK_SKIP, INTENT_PATH, INTENT_LEGACY_PATH, physicalPath } = require("./work/paths.js");

const KEY = /^[\w-]{1,80}~[\w-]{1,80}$/;
// Windows / macOS 的文件系统默认不区分大小写，git 在这两处也默认 core.ignorecase=true：忽略规则同样不区分大小写。
const IGNORE_CASE = process.platform === "win32" || process.platform === "darwin";

// ---------- .gitignore：常用的那些写法（注释、! 取反、末尾 / 只管目录、带 / 的从所在目录算起、* ? ** [..]） ----------
// Git 的通配按字节走；用 Latin-1 把 UTF-8 的每个字节映到一个正则字符，ASCII 不必转换。
const globBytes = text => (/[^\x00-\x7f]/.test(text) ? Buffer.from(text, "utf8").toString("latin1") : text);
const byteAtom = ch => `\\x${ch.charCodeAt(0).toString(16).padStart(2, "0")}`;
const POSIX_CLASSES = new Map([
  ["alnum", "0-9A-Za-z"],
  ["alpha", "A-Za-z"],
  ["blank", "\\x09\\x20"],
  ["cntrl", "\\x00-\\x1f\\x7f"],
  ["digit", "0-9"],
  ["graph", "\\x21-\\x7e"],
  ["lower", "a-z"],
  ["print", "\\x20-\\x7e"],
  ["punct", "\\x21-\\x2f\\x3a-\\x40\\x5b-\\x60\\x7b-\\x7e"],
  ["space", "\\x09-\\x0d\\x20"],
  ["upper", "A-Z"],
  ["xdigit", "0-9A-Fa-f"]
]);
// Git 先把区间起点当作成员读一遍，因此 [z-a] 仍匹配 z；转义的连字符只作字面量。
// 逐个生成正则原子，类本身不能跨目录分隔符。
function ignoreClass(text, start) {
  const negate = text[start] === "!" || text[start] === "^";
  let i = start + Number(negate),
    members = "",
    previous = "";
  do {
    let ch = text[i];
    if (!ch) return null; // 没有闭合，Git 也不会匹配这条通配
    if (ch === "\\") {
      ch = text[++i];
      if (!ch) return null;
      members += byteAtom(ch);
    } else if (ch === "-" && previous && text[i + 1] && text[i + 1] !== "]") {
      let end = text[++i];
      if (end === "\\") end = text[++i];
      if (!end) return null;
      if (previous <= end) members += `${byteAtom(previous)}-${byteAtom(end)}`;
      ch = "";
    } else if (ch === "[" && text[i + 1] === ":") {
      const end = text.indexOf("]", i + 2);
      if (end < 0) return null;
      if (end > i + 2 && text[end - 1] === ":") {
        const set = POSIX_CLASSES.get(text.slice(i + 2, end - 1));
        if (!set) return null; // Git 不匹配未知的 POSIX 字符类
        members += set;
        i = end;
        ch = "";
      } else members += byteAtom(ch);
    } else members += byteAtom(ch);
    previous = ch;
  } while (text[++i] !== "]");
  return { end: i, body: `(?!/)[${negate ? "^" : ""}${members}]` };
}
function ignoreRule(line, base, legacyGlobstar = false) {
  let text = line.replace(/(?<!\\)\s+$/, "");
  if (!text || text.startsWith("#")) return null;
  const negate = text.startsWith("!");
  if (negate) text = text.slice(1);
  text = text.replace(/^\\([#!])/, "$1");
  const dirOnly = text.endsWith("/");
  if (dirOnly) text = text.slice(0, -1);
  const anchored = text.includes("/");
  text = text.replace(/^\//, "");
  if (!text) return null;
  text = globBytes(text);
  let body = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "*") {
      let end = i + 1;
      if (!legacyGlobstar) while (text[end] === "*") end++;
      else if (text[end] === "*") end++;
      const slash = text[end] === "/";
      // Git 只把完整路径分段里的连续星号当成跨目录通配。
      const globstar = end - i > 1 && (legacyGlobstar || ((!i || text[i - 1] === "/") && (slash || end === text.length)));
      body += globstar ? (slash ? "(?:.*/)?" : ".*") : "[^/]*";
      i = end - 1 + Number(globstar && slash);
    } else if (ch === "?") body += "[^/]";
    else if (ch === "[") {
      const set = ignoreClass(text, i + 1);
      if (!set) return null;
      body += set.body;
      i = set.end;
    } else if (ch === "\\" && i + 1 < text.length) body += text[++i].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    else body += ch.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return {
    negate,
    dirOnly,
    base: globBytes(base),
    test: new RegExp(anchored ? `^${body}$` : `^(?:.*/)?${body}$`, IGNORE_CASE ? "is" : "s")
  };
}
/** 这一层的 .gitignore 接在上层的规则后面；根上先读仓库自己的 .git/info/exclude（不随仓库走的那份，git 一样认） @param {string} abs @param {string} rel @param {any[]} rules @param {boolean} legacyGlobstar */
function rulesFor(abs, rel, rules, legacyGlobstar) {
  if (!rel) rules = rulesIn(path.join(abs, ".git", "info", "exclude"), "", rules, legacyGlobstar);
  return rulesIn(path.join(abs, ".gitignore"), rel, rules, legacyGlobstar);
}
/** @param {string} file @param {string} rel @param {any[]} rules @param {boolean} legacyGlobstar */
function rulesIn(file, rel, rules, legacyGlobstar) {
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") debugWarn(`忽略规则读不出（${file}）`, error);
    return rules;
  }
  const own = text
    .split(/\r?\n/)
    .map(line => ignoreRule(line, rel, legacyGlobstar))
    .filter(Boolean);
  return own.length ? [...rules, ...own] : rules;
}
// 后写的规则盖过先写的（git 的规矩）；规则里的路径从写它的那一层算起
function ignored(rules, rel, dir) {
  if (!rules.length) return false;
  rel = globBytes(rel);
  let out = false;
  for (const rule of rules) {
    if (rule.dirOnly && !dir) continue;
    const sub = rule.base ? (rel.startsWith(`${rule.base}/`) ? rel.slice(rule.base.length + 1) : null) : rel;
    if (sub !== null && rule.test.test(sub)) out = !rule.negate;
  }
  return out;
}

/** @param {{ home: () => string, skip?: () => string[], deleted?: (id: string) => boolean, route?: typeof jsonRoute }} options */
module.exports = function createCheckpoints({ home, skip = () => [], deleted = () => false, route = jsonRoute }) {
  const same = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
  /** @typedef {{ dir: string, objects: string, book: string, index: string }} StoreDirs */
  /** @typedef {StoreDirs & { full: string, alt?: StoreDirs }} Store */
  /** @param {string} dir @returns {StoreDirs} */
  const storeAt = dir => ({ dir, objects: path.join(dir, "对象"), book: path.join(dir, "册"), index: path.join(dir, "索引.json") });
  /** @param {string} root @returns {Store} */
  function storeOf(root) {
    const full = path.resolve(root);
    // 键与 root-lock 同口径：同一处经目录联接换一种写法进来的，也算同一份册（见报告线索）。
    // full 仍是字面路径——走目录、拼文件都用它，只把「哪一份册」认到真实路径上
    let actual = full;
    try {
      actual = physicalPath(full);
    } catch {}
    const codeOf = dir =>
      crypto
        .createHash("sha1")
        .update(process.platform === "win32" ? dir.toLowerCase() : dir)
        .digest("hex")
        .slice(0, 12);
    const code = codeOf(actual),
      /** @type {Store} */
      store = { full, ...storeAt(path.join(home(), code)) };
    // 早先按字面路径分册（同一处经目录联接换了写法进来的，那时算两本）。新的这一本里找不到某张册时回旧的那一本找：
    // 只读、不搬、不合并，也不删——旧册连同它的对象都还在原处，退回照样能用（见报告线索的兼容一条）
    const legacy = codeOf(full);
    if (legacy !== code) store.alt = storeAt(path.join(home(), legacy));
    return store;
  }
  const objectPath = (store, hash) => path.join(store.objects, hash.slice(0, 2), hash.slice(2));
  // 旧的册连同它的对象留在旧的那一份里：这一份里没有就回那里找（只是读，不搬也不删）
  const objectFile = (store, hash) => {
    const primary = objectPath(store, hash);
    if (!store.alt || fs.existsSync(primary)) return primary;
    const legacy = objectPath(store.alt, hash);
    return fs.existsSync(legacy) ? legacy : primary;
  };
  const objectBytes = (store, hash) => fs.readFileSync(objectFile(store, hash));
  // 同一张册可能只在旧的那一本里（这个键那时按字面路径记下的）
  const pageOf = (store, key) => {
    const page = readJsonFile(path.join(store.book, `${key}.json`), null);
    if (page || !store.alt) return page;
    return readJsonFile(path.join(store.alt.book, `${key}.json`), null);
  };
  // 同一个目录一回只办一件（两段对话同绑一个目录、同时动手）：索引、对象都不至于互相踩
  /** @type {Map<string, Promise<any>>} */
  const queues = new Map();
  // 删除只作废当时在途的拍摄；恢复同一 id 后的新拍摄不受牵连。
  /** @type {Set<{ prefix: string, discarded: boolean }>} */
  const taking = new Set();
  function serial(store, task) {
    const before = queues.get(store.dir) || Promise.resolve(),
      run = before.catch(() => {}).then(task),
      tail = run.catch(() => {});
    queues.set(store.dir, tail);
    return run.finally(() => {
      if (queues.get(store.dir) === tail) queues.delete(store.dir);
    });
  }
  function putObject(store, text) {
    const hash = crypto.createHash("sha1").update(text).digest("hex"),
      file = objectPath(store, hash);
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeAtomic(file, text);
    }
    return hash;
  }
  // 一件文件：边读边算哈希边写进临时文件，读完按哈希归位（已有同样内容的就扔掉这份）
  async function storeFile(store, abs) {
    fs.mkdirSync(store.objects, { recursive: true });
    const temp = path.join(store.objects, `.in-${process.pid}-${crypto.randomBytes(4).toString("hex")}`),
      hash = crypto.createHash("sha1");
    try {
      await pipeline(
        fs.createReadStream(abs),
        new Transform({
          transform(chunk, _encoding, done) {
            hash.update(chunk);
            done(null, chunk);
          }
        }),
        fs.createWriteStream(temp)
      );
      const digest = hash.digest("hex"),
        file = objectPath(store, digest);
      if (fs.existsSync(file)) fs.rmSync(temp, { force: true });
      else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.renameSync(temp, file);
      }
      return digest;
    } catch (error) {
      fs.rmSync(temp, { force: true });
      throw error;
    }
  }
  // 走一遍目录：每件文件交给 visit（拿到相对路径与 stat），返回这一层的条目；跳过的与读不了的照上面的规矩。
  // .yan/ 常被仓库的 .gitignore 整棵忽略（目录记忆与运行数据不随仓库提交），可图是任务状态：退回代码时它得跟着退。
  // 所以即使 .yan 整棵被忽略，也为图进去一趟：其余内容照旧跳过，不下钻
  const INTENT_DIR = INTENT_PATH.slice(0, INTENT_PATH.lastIndexOf("/")),
    INTENT_PATHS = [INTENT_PATH, INTENT_LEGACY_PATH],
    isIntent = rel => INTENT_PATHS.includes(rel);
  async function walk(
    root,
    visit,
    onUnreadable = (/** @type {string} */ _rel) => {},
    onSkipped = (/** @type {string} */ _rel) => {},
    legacyGlobstar = false
  ) {
    const skipped = skip().map(dir => path.resolve(dir));
    /** @param {boolean} sealed 这一层整棵被忽略、只为收图进来：除它以外一律记「不明」 */
    const down = async (abs, rel, rules, sealed) => {
      // 浏览的起点自己就是跳过的一处（工作目录选成了存储根本身）：整棵都不记——不这么判，
      // 「检查点/」「对话/」会被自己照进快照，退回时把它们当作新增删掉
      if (skipped.some(dir => same(dir, path.resolve(abs)))) return [];
      const own = rulesFor(abs, rel, rules, legacyGlobstar),
        entries = (await fs.promises.readdir(abs, { withFileTypes: true })).sort((a, b) =>
          a.name < b.name ? -1 : a.name > b.name ? 1 : 0
        ),
        items = [];
      for (const entry of entries) {
        const full = path.join(abs, entry.name),
          sub = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink() || skipped.some(dir => same(dir, full))) {
          if (isIntent(sub)) items.push(["x", entry.name]);
          continue;
        }
        // 只为收图而进来的这一层：别的（记忆、探针、日志、浏览器配置）一律「不明」，不下钻
        if (sealed && !(entry.isFile() && isIntent(sub))) {
          onSkipped(sub);
          items.push(["x", entry.name]);
          continue;
        }
        if (entry.isDirectory()) {
          if (WORK_SKIP.has(entry.name)) continue;
          const shut = ignored(own, sub, true),
            // 图还没创建也进去看一眼：确认它那一刻不存在，退回才能删掉这一答新建的。
            reenter = shut && sub === INTENT_DIR;
          if (shut && !reenter) {
            onSkipped(sub);
            items.push(["x", entry.name]);
            continue;
          }
          let inner;
          try {
            inner = await down(full, sub, own, reenter);
          } catch {
            onUnreadable(sub);
            items.push(["x", entry.name]);
            continue;
          }
          items.push(["d", entry.name, inner]);
          // 整棵被忽略、只为图进来的这一层，自己也要记一笔「不明」：只记了底下现有的几个兄弟，
          // 日后 .gitignore 那条规则去掉、新露出来的兄弟（日志、探针）就会被当成这一答新加的删掉
          if (reenter) items.push(["x", entry.name]);
        } else if (entry.isFile()) {
          const shut = ignored(own, sub, false);
          if (shut && !isIntent(sub)) {
            onSkipped(sub);
            items.push(["x", entry.name]);
          } else items.push(await visit(full, sub, entry.name));
        }
      }
      return items;
    };
    return down(root, "", [], false);
  }
  // ---------- 记下此刻 ----------
  async function take(rootDir, key) {
    const store = storeOf(rootDir),
      // 拍这张册的工夫里这段对话被删了（见 dropConversation）：写书之前再看一眼
      prefix = key.slice(0, key.indexOf("~") + 1),
      capture = { prefix, discarded: deleted(prefix.slice(0, -1)) };
    taking.add(capture);
    return serial(store, async () => {
      const started = Date.now(),
        index = readJsonFile(store.index, {}),
        next = {};
      let files = 0,
        read = 0;
      const tree = await walk(store.full, async (abs, rel, name) => {
        let stat;
        try {
          stat = await fs.promises.stat(abs);
          const seen = index[rel];
          let hash =
            seen &&
            seen[0] === stat.size &&
            seen[1] === stat.mtimeMs &&
            seen[3] === stat.ctimeMs &&
            fs.existsSync(objectPath(store, seen[2]))
              ? seen[2]
              : "";
          if (!hash) {
            hash = await storeFile(store, abs);
            read += 1;
          }
          next[rel] = [stat.size, stat.mtimeMs, hash, stat.ctimeMs];
          files += 1;
          return ["f", name, hash, stat.size, ...(process.platform === "win32" ? [] : [stat.mode & 0o777])];
        } catch {
          return ["x", name];
        }
      });
      // 目录树自下而上存成对象：没变的子目录哈希不变
      const save = items => putObject(store, JSON.stringify(items.map(item => (item[0] === "d" ? ["d", item[1], save(item[2])] : item))));
      const rootHash = save(tree);
      // 在途删除记在本次拍摄上，恢复对话也不会让旧拍摄重新落册。
      // 晚到的请求认对话目录现有的删除记录，不靠任意时长猜它是不是已经恢复。
      if (capture.discarded || deleted(prefix.slice(0, -1))) {
        collect(store);
        return { key, files, read, ms: Date.now() - started, discarded: true };
      }
      fs.mkdirSync(store.book, { recursive: true });
      writeAtomic(
        path.join(store.book, `${key}.json`),
        JSON.stringify({ 言: "检查点", root: store.full, at: Date.now(), tree: rootHash, files, globstar: 2 })
      );
      writeAtomic(store.index, JSON.stringify(next));
      return { key, files, read, ms: Date.now() - started };
    }).finally(() => taking.delete(capture));
  }
  // ---------- 对照、退回 ----------
  // 册上那一刻：路径 → 哈希；不明的另记（退回时不碰）
  function snapshotOf(store, key) {
    const page = pageOf(store, key);
    if (!page?.tree) throw Error("这一答的检查点已不在");
    const files = new Map(),
      unknown = new Set(),
      dirs = new Set(),
      modes = new Map();
    const read = (hash, rel) => {
      if (!/^[0-9a-f]{40}$/.test(hash)) throw Error("检查点目录对象编号无效");
      const bytes = objectBytes(store, hash);
      if (crypto.createHash("sha1").update(bytes).digest("hex") !== hash) throw Error("检查点目录对象内容与编号不符");
      const items = JSON.parse(bytes.toString("utf8"));
      for (const [kind, name, ref, , mode] of items) {
        const sub = rel ? `${rel}/${name}` : name;
        if (kind === "d") {
          dirs.add(sub);
          read(ref, sub);
        } else if (kind === "f") {
          if (!/^[0-9a-f]{40}$/.test(ref)) throw Error("检查点文件对象编号无效");
          files.set(sub, ref);
          if (Number.isInteger(mode) && mode >= 0 && mode <= 0o777) modes.set(sub, mode);
        } else unknown.add(sub);
      }
    };
    read(page.tree, "");
    return { files, unknown, dirs, modes, legacyGlobstar: page.globstar !== 2 };
  }
  // 此刻的目录：路径 → 哈希（大小、时刻与索引对得上的不重读），连同此刻有哪些夹
  async function presentOf(store, legacyGlobstar) {
    const index = readJsonFile(store.index, {}),
      files = new Map(),
      dirs = new Set(),
      unknown = new Set(),
      skipped = new Set(),
      modes = new Map();
    const tree = await walk(
      store.full,
      async (abs, rel, name) => {
        try {
          const stat = await fs.promises.stat(abs),
            seen = index[rel];
          files.set(
            rel,
            seen && seen[0] === stat.size && seen[1] === stat.mtimeMs && seen[3] === stat.ctimeMs ? seen[2] : await fileHash(abs)
          );
          if (process.platform !== "win32") modes.set(rel, stat.mode & 0o777);
          return ["f", name];
        } catch {
          // 读不到是「不明」，不能当成内容变了或文件丢了。
          unknown.add(rel);
          return ["x", name];
        }
      },
      rel => unknown.add(rel),
      rel => skipped.add(rel),
      legacyGlobstar
    );
    const collectDirs = (items, rel) => {
      for (const item of items) {
        const sub = rel ? `${rel}/${item[1]}` : item[1];
        if (item[0] === "d") {
          dirs.add(sub);
          collectDirs(item[2], sub);
        }
      }
    };
    collectDirs(tree, "");
    return { files, dirs, unknown, modes, skipped };
  }
  // 要动哪几件：changed 改回、removed（此刻没有）补回、added（那一刻没有）删去。
  // 夹只在底下一件文件也不牵涉时才单列（路径带 /）：空夹建了或删了，文件那几行管不到它
  async function changesOf(store, key) {
    const then = snapshotOf(store, key),
      // 旧册沿用旧通配口径，避免把从前不看的新文件当成可删除的新增。
      now = await presentOf(store, then.legacyGlobstar),
      changes = [];
    // 路径集合已在内存：沿祖先查不明项，不必为每件文件重扫整张表。
    const under = (paths, rel) => {
      for (let at = rel; at !== "."; at = path.posix.dirname(at)) {
        if (paths.has(at)) return true;
      }
      return false;
    };
    const unobserved = rel => under(now.unknown, rel);
    // 那一刻记过的路径，此刻若落在忽略规则里（自己或某个祖先被挡住），扫描根本没看它：
    // 分不清是「真的删了」还是「只是不再看」，而退回要换掉的正是它此刻的内容。
    // 逐条查明实际状态，把现件纳入清单与确认版本——确认后再改，版本就对不上了。
    // 确实不在的（ENOENT）仍是 removed；读不出的记作不明，退回时不动它。
    const hidden = rel => under(now.skipped, rel);
    for (const rel of [...then.files.keys(), ...then.dirs]) {
      if (now.files.has(rel) || now.dirs.has(rel) || unobserved(rel) || !hidden(rel)) continue;
      const abs = path.join(store.full, ...rel.split("/"));
      try {
        // 用 lstat，不跟着链接走过去：链接照规矩不算现件（扫描本来就不记它），若拿 stat 跟过去，
        // 会把链接目标的正文读进检查点、又当作确认版本；退回时 restore 本就先 unlink 链接再补回，
        // 这里让它照「此刻没有」走同一条路即可。
        const stat = await fs.promises.lstat(abs);
        if (stat.isSymbolicLink()) continue;
        if (stat.isFile()) {
          now.files.set(rel, await fileHash(abs));
          if (process.platform !== "win32") now.modes.set(rel, stat.mode & 0o777);
        } else if (stat.isDirectory()) now.dirs.add(rel);
      } catch (error) {
        if (error.code !== "ENOENT") now.unknown.add(rel);
      }
    }
    for (const [rel, hash] of then.files) {
      if (unobserved(rel)) continue;
      const mode = then.modes.get(rel);
      if (!now.files.has(rel)) {
        // 此刻不在读到的集合里：可能是真缺了，也可能还在、只是被新写的忽略规则（或权限）挡在扫描之外。
        // 还在的，按它此刻的样子记下来——照旧补回，但确认之后再被改过就停在这一件上；
        // 真缺的记 null（那一刻没有），退回时得它此刻仍然没有（或已是上一回补回的那一份）。
        // 有但不是普通件的（夹、链接、读不出）：undefined，退回时照原样让位。
        const target = path.join(store.full, ...rel.split("/"));
        changes.push({ path: rel, kind: "removed", hash, mode, was: await stateOf(target) });
      } else if (now.files.get(rel) !== hash || (mode !== undefined && now.modes.has(rel) && now.modes.get(rel) !== mode)) {
        changes.push({ path: rel, kind: "changed", hash, mode, was: now.files.get(rel), wasMode: now.modes.get(rel) });
      }
    }
    // 那一刻读不了的（被占着的文件、进不去的夹）与忽略的，连同其下的，此刻有也不删
    const unclear = rel => {
      // 确实读过 .yan 这一层、图也没有单独记作不明：它的缺席是已知的，不能被父层的不明盖住。
      if (isIntent(rel) && then.dirs.has(INTENT_DIR) && !then.unknown.has(rel)) return false;
      return under(then.unknown, rel);
    };
    for (const rel of now.files.keys())
      if (!then.files.has(rel) && !unclear(rel)) changes.push({ path: rel, kind: "added", was: now.files.get(rel) });
    // 每棵树只索引一回有后代的夹；共享祖先已有记录时即可停。
    const parentsOf = tree => {
      const parents = new Set();
      for (const paths of [tree.files.keys(), tree.dirs])
        for (const rel of paths)
          for (let dir = path.posix.dirname(rel); dir !== "." && !parents.has(dir); dir = path.posix.dirname(dir)) parents.add(dir);
      return parents;
    };
    const thenParents = parentsOf(then),
      nowParents = parentsOf(now);
    for (const dir of then.dirs) if (!now.dirs.has(dir) && !thenParents.has(dir)) changes.push({ path: `${dir}/`, kind: "removed" });
    for (const dir of now.dirs)
      if (
        !then.dirs.has(dir) &&
        !unclear(dir) &&
        !nowParents.has(dir) &&
        // 底下只有忽略的（node_modules、.gitignore 写了的）不算空夹，删不得
        !fs.readdirSync(path.join(store.full, ...dir.split("/"))).length
      )
        changes.push({ path: `${dir}/`, kind: "added" });
    changes.sort((a, b) => (a.path < b.path ? -1 : 1));
    // 用户确认的是这份清单及其中各件的当前版本；同名同类的再次修改也须重新确认。
    const version = crypto
      .createHash("sha256")
      .update(JSON.stringify(changes.map(change => [change, now.files.get(change.path), now.modes.get(change.path)])))
      .digest("hex");
    return { changes, dirs: then.dirs, version };
  }
  // 补回、改回之前，从根往下逐层看那条路：那一刻的夹此刻成了链接（目录联接、符号链接）的拆掉链接、建回真夹——
  // 不然 mkdir 与写入会顺着链接落到目录之外；成了文件的、或别的说不清的，宁可这一件不动
  function realParent(root, rel) {
    let dir = root;
    for (const name of rel.split("/").slice(0, -1)) {
      dir = path.join(dir, name);
      const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) fs.unlinkSync(dir);
      else if (stat && !stat.isDirectory()) throw Error("那一刻的夹此刻是一件文件");
      if (!stat?.isDirectory()) fs.mkdirSync(dir);
    }
    return dir;
  }
  // 这一件此刻在不在、是什么：null 是没有，哈希是普通件的内容；undefined 是有、但不是能拿内容比对的普通件（夹、链接、读不出）
  async function stateOf(target) {
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isFile()) return undefined;
    try {
      return await fileHash(target);
    } catch {
      return undefined;
    }
  }
  // 对照时这一件是什么样子（was 是哈希，null 是那一刻没有）：临时件已备好、动手之前再核一次。
  // 确认之后又有谁写了它，就停在这一件上，不覆盖人家刚写的内容
  async function unchangedSince(target, was, restoring = null, wasMode = undefined) {
    // 那一刻有、但不是普通件（夹、链接、读不出）：没法比内容，照原样让位，退回本来就该把它换掉
    if (was === undefined) return true;
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (was === null) {
      // 对照时没有这一件：得它此刻仍然没有，才谈得上「补回不会盖掉谁」。
      // 确认之后别人在这里新建的那份是新内容，不能拿检查点里的旧件盖掉；
      // 上一回已经补回的那一份（同一件内容的哈希）照旧放行，免得重跑同一回时把自己挡在门外。
      if (!stat) return true;
      if (!stat.isFile() || restoring == null) return false;
      try {
        return (await fileHash(target)) === restoring;
      } catch {
        return false;
      }
    }
    if (!stat) return true;
    if (!stat.isFile()) return false;
    // 内容没变、权限被改过：检查点也记着权限，退回会一并改回去，同样算「确认之后又动过」
    if (wasMode !== undefined && process.platform !== "win32" && (stat.mode & 0o777) !== wasMode) return false;
    try {
      // 与对照时一样，或本就是这份检查点要恢复的那一份（重跑一回的），都不算变
      const now = await fileHash(target);
      return now === was || (restoring != null && now === restoring);
    } catch {
      return false;
    }
  }
  async function restore(rootDir, key, confirmed) {
    const store = storeOf(rootDir);
    return serial(store, async () => {
      const { changes, dirs, version } = await changesOf(store, key);
      if (version !== confirmed) throw Error("目录在确认后已有变动，请重新退回");
      const failed = [];
      let restored = 0,
        removed = 0;
      // 先验要恢复的对象，再动工作目录；坏对象不能让本来还在的新增文件先消失。
      for (const change of changes) {
        if (!change.hash) continue;
        try {
          if ((await fileHash(objectFile(store, change.hash))) !== change.hash) throw Error("检查点文件对象内容与编号不符");
        } catch (error) {
          failed.push(`${change.path}：${errorText(error, 80)}`);
        }
      }
      if (failed.length) return { restored, removed, failed };
      // 先删后补：文件被换成同名的夹（或反过来）时，占着那条路的先让开
      for (const change of [...changes.filter(c => c.kind === "added"), ...changes.filter(c => c.kind !== "added")]) {
        const rel = change.path.replace(/\/$/, ""),
          target = path.join(store.full, ...rel.split("/"));
        let temp = "";
        try {
          if (change.kind === "added") {
            if (change.path.endsWith("/")) fs.rmdirSync(target);
            else {
              // 待删的新增件在确认之后又被写过：那是新内容，不再按「那一刻没有」删掉
              if (!(await unchangedSince(target, change.was))) throw Error("确认之后这一件又改过，未删");
              fs.rmSync(target, { force: true });
            }
            removed += 1;
            // 删空了的夹，那一刻没有的一并删去（一层层往上，到根为止）
            for (let up = path.posix.dirname(rel); up !== "." && !dirs.has(up); up = path.posix.dirname(up)) {
              const dir = path.join(store.full, ...up.split("/"));
              if (fs.readdirSync(dir).length) break;
              fs.rmdirSync(dir);
            }
          } else if (change.path.endsWith("/")) {
            realParent(store.full, change.path);
            restored += 1;
          } else {
            const parent = realParent(store.full, rel),
              stat = fs.lstatSync(target, { throwIfNoEntry: false });
            temp = path.join(parent, `.yan-restore-${process.pid}-${crypto.randomBytes(8).toString("hex")}.tmp`);
            const hash = crypto.createHash("sha1");
            await pipeline(
              fs.createReadStream(objectFile(store, change.hash)),
              new Transform({
                transform(chunk, _encoding, done) {
                  hash.update(chunk);
                  done(null, chunk);
                }
              }),
              fs.createWriteStream(temp, { flags: "wx", mode: 0o600 })
            );
            if (hash.digest("hex") !== change.hash) throw Error("检查点文件对象内容与编号不符");
            // 临时件已备好、原件还没让位：这一刻再核一次它，确认之后被改过就停，不覆盖
            if (!(await unchangedSince(target, change.was, change.hash, change.wasMode))) throw Error("确认之后这一件又改过，未覆盖");
            if (process.platform !== "win32") {
              const fallbackMode = stat?.isFile() ? stat.mode & 0o777 : 0o666 & ~process.umask();
              fs.chmodSync(temp, change.mode ?? fallbackMode);
            }
            // 校验成功后才让原件让位；空夹之外的目录仍不动。
            if (stat?.isSymbolicLink()) fs.unlinkSync(target);
            else if (stat?.isDirectory()) fs.rmdirSync(target);
            fs.renameSync(temp, target);
            temp = "";
            restored += 1;
          }
        } catch (error) {
          if (temp) {
            try {
              fs.rmSync(temp, { force: true });
            } catch {}
          }
          failed.push(`${change.path}：${errorText(error, 80)}`);
        }
      }
      return { restored, removed, failed };
    });
  }
  // ---------- 清理：对话删了，它的几张册跟着删，没有册再用的对象删去 ----------
  function bookEntries(store) {
    try {
      return fs.readdirSync(store.book);
    } catch (error) {
      if (error.code === "ENOENT") return []; // 册尚未建；其他读取失败不等于空册。
      throw error;
    }
  }
  function collect(store) {
    const keep = new Set(),
      visitedTrees = new Set(),
      validHash = hash => typeof hash === "string" && /^[0-9a-f]{40}$/.test(hash),
      mark = hash => {
        if (!validHash(hash)) throw Error("检查点目录对象编号无效");
        if (visitedTrees.has(hash)) return;
        visitedTrees.add(hash);
        keep.add(hash);
        const bytes = fs.readFileSync(objectPath(store, hash));
        if (crypto.createHash("sha1").update(bytes).digest("hex") !== hash) throw Error("检查点目录对象内容与编号不符");
        const items = JSON.parse(bytes.toString("utf8"));
        if (!Array.isArray(items)) throw Error("检查点目录对象损坏");
        for (const item of items) {
          if (!Array.isArray(item) || !["d", "f", "x"].includes(item[0])) throw Error("检查点条目损坏");
          if (item[0] === "d") mark(item[2]);
          else if (item[0] === "f") {
            if (!validHash(item[2])) throw Error("检查点文件对象编号无效");
            keep.add(item[2]);
          }
        }
      };
    // 只在所有仍存活的册及目录对象都能读全时才清理。暂时读不到不等于没人引用。
    // 文件内容可能恰好等于目录对象 JSON，不能以 keep 判断子树已经遍历。
    try {
      for (const name of bookEntries(store)) {
        if (!name.endsWith(".json")) continue;
        const page = JSON.parse(fs.readFileSync(path.join(store.book, name), "utf8"));
        mark(page?.tree);
      }
    } catch {
      return;
    }
    for (const prefix of fs.existsSync(store.objects) ? fs.readdirSync(store.objects) : []) {
      const dir = path.join(store.objects, prefix);
      if (!fs.statSync(dir).isDirectory()) continue;
      for (const rest of fs.readdirSync(dir)) if (!keep.has(prefix + rest)) fs.rmSync(path.join(dir, rest), { force: true });
      if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
    }
  }
  /** @param {string} conversation */
  async function dropConversation(conversation) {
    const prefix = `${String(conversation).replace(/[^\w-]/g, "")}~`;
    if (prefix === "~") return;
    for (const capture of taking) if (capture.prefix === prefix) capture.discarded = true;
    if (!fs.existsSync(home())) return;
    for (const code of fs.readdirSync(home())) {
      const store = storeAt(path.join(home(), code));
      // 在途拍摄已标作废，由拍摄那边丢弃并回收；已落册的在同一目录队列中删册、回收，不和拍摄并发改对象。
      await serial(store, async () => {
        const pages = bookEntries(store).filter(name => name.startsWith(prefix));
        if (!pages.length) return;
        for (const name of pages) fs.rmSync(path.join(store.book, name), { force: true });
        collect(store);
      });
    }
  }

  const keyOf = body => {
    const key = `${String(body.conversation || "").replace(/[^\w-]/g, "")}~${String(body.answer || "").replace(/[^\w-]/g, "")}`;
    if (!KEY.test(key)) throw Error("缺少对话或答的 id");
    return key;
  };
  const rootOf = body => {
    const root = String(body.root || "");
    if (!path.isAbsolute(root) || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw Error("目录不在");
    return root;
  };
  let active = 0;
  const scoped = (handle, describe) =>
    route(async body => {
      active += 1;
      try {
        return await handle(body);
      } finally {
        active -= 1;
      }
    }, describe);
  return {
    dropConversation,
    busy: () => active > 0 || queues.size > 0,
    routes: {
      "POST /api/checkpoint/take": scoped(
        body => take(rootOf(body), keyOf(body)),
        error => `检查点未能记下：${errorText(error, 200)}`
      ),
      "POST /api/checkpoint/diff": scoped(
        async body => {
          const { changes, version } = await changesOf(storeOf(rootOf(body)), keyOf(body));
          return { changes: changes.map(({ path: file, kind }) => ({ path: file, kind })), version };
        },
        error => errorText(error, 200)
      ),
      "POST /api/checkpoint/restore": scoped(
        body => restore(rootOf(body), keyOf(body), body.version),
        error => `未能退回：${errorText(error, 200)}`
      )
    }
  };
};
module.exports.ignoreRule = ignoreRule;
module.exports.ignored = ignored;
