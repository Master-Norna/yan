// 言 · 桥接的存储根：卷宗、对话、配置统一落在一个目录里，默认 ~/.yan/：
//   对话/      一段对话一个 JSON 文件（见 server/chats.js）
//   卷宗/      模型写出的成品与用户收进来的文件（见 server/work/archive.js）
//   附件/      对话里附件的原件，一件一个原件加一份元数据（见 server/files.js）
//   技能/      言自己认的技能，一份一个目录、内有 SKILL.md（见 server/skills.js）
//   配置.json  设置、模型配置（含 API Key）、记忆与草稿——几个浏览器共用这一份，不再各存一套
//   用量.json  按日记的各类用量（见 server/usage.js）
// 在设置里换了位置：目标已有配置时直接接用，否则复制旧根（不含环境）；macOS 写 ~/Library/Application Support/言/位置.json，其余平台沿用 %APPDATA%\言\位置.json（未设 APPDATA 时 ~/AppData/Roaming），写明搬去了哪（旧数据原样留着，确认无误后可自行删去）。
// 条子不放在 ~/.yan 里：旧处是叫人自行删去的，条子若在里头，删了旧数据也就删了条子，下次开又回到默认处。
// YAN_HOME 指定启动时的根，不读位置条子；这一进程中仍可换根，但不写位置条子
// 由 server.js 装配：working 报各页正作答的有几段，background 报有没有后台指令在跑，environment 报环境是否正在准备或清空。
// 这几样都占着根，换位置要等它们松手。
"use strict";
const { sendJson, jsonRoute, errorText, writeAtomic, parseJsonText, readJsonFile } = require("./http.js");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { expandHome, pathIsInside, physicalPath } = require("./work/paths.js");

const MAC = process.platform === "darwin",
  PRIVATE = process.platform !== "win32",
  SECRET_MODE = 0o600,
  PRIVATE_DIR_MODE = 0o700;
// 配置里是明文的 API Key（模型、专司、MCP 的 token 都在这一份里）：POSIX 上只给本人读写。
// Windows 没有这套权限位，靠的是账户隔离，chmod 不生效
function privateMode(file, mode) {
  if (!PRIVATE) return;
  try {
    fs.chmodSync(file, mode);
  } catch {}
}

/** @param {{ working?: () => number, background?: () => boolean, environment?: () => boolean, beforeMove?: () => void, onMove?: () => void, acquire?: (root: string) => () => void }} [options] */
module.exports = function createStore({
  working = () => 0,
  background = () => false,
  environment = () => false,
  beforeMove = () => {},
  onMove = () => {},
  acquire = () => () => {}
} = {}) {
  const HOME_ROOT = path.join(os.homedir(), ".yan"),
    POINTER_DIR = MAC
      ? path.join(os.homedir(), "Library", "Application Support")
      : process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
    POINTER = path.join(POINTER_DIR, "言", "位置.json"),
    // 早前 macOS 版沿用了 Windows 的 %APPDATA% 写法：新条子读不到时才读旧条子，写新条子时尽力清掉旧条子
    LEGACY_POINTER = MAC ? path.join(os.homedir(), "AppData", "Roaming", "言", "位置.json") : "",
    CONFIG_FILE = "配置.json";
  // 把现存祖先的链接也算进去，避免选到旧根内部的 junction 后递归拷贝自身。
  function inside(from, to) {
    return pathIsInside(physicalPath(from).toLowerCase(), physicalPath(to).toLowerCase());
  }
  function readPointer(file) {
    const pointed = readJsonFile(file)?.root;
    return typeof pointed === "string" && path.isAbsolute(pointed) ? path.resolve(pointed) : "";
  }
  // 新条子写入是搬家的提交点：写成了才算搬完，写失败 handleMove 把根退回去，两边仍一致。
  // 早前 macOS 版落在 ~/AppData/Roaming 的旧条子只是兼容性残留，读取时 POINTER 优先于它；清理尽力而为——
  // 删不掉（比如父目录只读）不翻搬家的结果，残留条子也会被新条子盖住
  function dropLegacyPointer() {
    if (!LEGACY_POINTER) return;
    try {
      fs.rmSync(LEGACY_POINTER, { force: true });
    } catch {}
  }
  function writePointer(target) {
    if (target.toLowerCase() === HOME_ROOT.toLowerCase()) {
      // 回默认处在 macOS 上也显式写条子：旧条子删不掉时它重启后仍在，而 POINTER 优先于它，默认处照旧生效
      if (MAC) {
        fs.mkdirSync(path.dirname(POINTER), { recursive: true });
        writeAtomic(POINTER, JSON.stringify({ 言: "位置", root: HOME_ROOT }, null, 1), true);
      } else {
        fs.rmSync(POINTER, { force: true });
      }
      dropLegacyPointer();
      return;
    }
    fs.mkdirSync(path.dirname(POINTER), { recursive: true });
    writeAtomic(POINTER, JSON.stringify({ 言: "位置", root: target }, null, 1), true);
    dropLegacyPointer();
  }
  function initialRoot() {
    if (process.env.YAN_HOME) return path.resolve(expandHome(process.env.YAN_HOME));
    return readPointer(POINTER) || (LEGACY_POINTER && readPointer(LEGACY_POINTER)) || HOME_ROOT;
  }
  let root = initialRoot(),
    revision = 0;
  let release = () => {};
  function sameRoot(other) {
    if (typeof other !== "string" || !path.isAbsolute(other)) return false;
    try {
      const a = physicalPath(root),
        b = physicalPath(other);
      return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
    } catch {
      return false;
    }
  }
  function claimRoot() {
    release = acquire(root);
    // 从旧版升上来的根里，配置与备份还是照 umask 落下的 0644 / 0755：取得所有权时收紧一次
    privateMode(paths().config, SECRET_MODE);
    privateMode(path.join(root, "配置备份"), PRIVATE_DIR_MODE);
  }
  function releaseRoot() {
    release();
  }
  // 归当前存储根的请求：收请求体也要等，不能等完才问「现在在哪」；往返切回同一路也已是新一回。
  // root 由页面在发起时带来，旧页尚未得知换根的也不能把内容写进新处。不带 root 的本机脚本仍可用。
  function scopedRoute(handle, describe = errorText, { rootKey = "root", limit = undefined } = {}) {
    return (req, res) => {
      const at = revision;
      return jsonRoute(
        (body, request, response) => {
          const expected = typeof body[rootKey] === "string" && body[rootKey] ? path.resolve(body[rootKey]) : "";
          if (at !== revision || (expected && expected.toLowerCase() !== root.toLowerCase()))
            throw Error("存储位置已变化，请刷新页面后重试");
          return handle(body, request, response);
        },
        describe,
        limit
      )(req, res);
    };
  }
  const paths = () => ({
    root,
    chats: path.join(root, "对话"),
    archive: path.join(root, "卷宗"),
    files: path.join(root, "附件"),
    env: path.join(root, "环境"),
    work: path.join(root, "工作"),
    skills: path.join(root, "技能"),
    config: path.join(root, CONFIG_FILE)
  });
  function ensureRoot() {
    const { chats, archive } = paths();
    fs.mkdirSync(chats, { recursive: true });
    fs.mkdirSync(archive, { recursive: true });
  }
  // 配置含模型与工具选择。每小时至多留一份改动前的快照，保留最近 168 份，
  // 遇到浏览器缓存误写时还能从同一存储根找回；快照与正本一样只在本机。
  function backupConfig(text) {
    const dir = path.join(root, "配置备份"),
      slot = new Date().toISOString().slice(0, 13).replace(/[-T:]/g, ""),
      file = path.join(dir, `${slot}.json`);
    fs.mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
    // 备份里与正本一样是明文 Key：目录只给本人进（旧版留下的宽权限一并收紧），文件只给本人读
    privateMode(dir, PRIVATE_DIR_MODE);
    if (!fs.existsSync(file)) writeAtomic(file, text, false, SECRET_MODE);
    const backups = fs
      .readdirSync(dir)
      .filter(name => /^\d{10}\.json$/.test(name))
      .sort();
    for (const name of backups.slice(0, -168)) fs.unlinkSync(path.join(dir, name));
  }
  // 给 bootstrap：页面据此知道对话与卷宗在哪、当前根有没有配置文件（这台浏览器上回若用的是别处，页面会说一声）
  function describe() {
    const p = paths();
    return { ...p, parent: path.dirname(root), fresh: !fs.existsSync(p.config) };
  }
  function readConfig(file) {
    let data;
    try {
      data = parseJsonText(fs.readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return { config: null, savedAt: 0 };
      throw error;
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("配置读不出来");
    const { 言: _mark, savedAt, ...config } = data;
    return { config, savedAt: Number(savedAt) || 0 };
  }
  const handleConfigLoad = scopedRoute(
    () => readConfig(paths().config),
    error => `配置读不出来：${errorText(error, 200)}`
  );
  const handleConfigSave = scopedRoute(
    async (body, req, res) => {
      if (!body.config || typeof body.config !== "object") throw Error("缺少配置内容");
      ensureRoot();
      // 页面带着它上次对齐时的时间戳（base）来写：磁盘上已有别处写过的更新的一份，就不写，把那份交回去，由页面合并后再写。
      // 不带 base 的（头一回立根、以浏览器为准的导入）照写
      let current = 0;
      let previous = "";
      try {
        previous = fs.readFileSync(paths().config, "utf8");
        const existing = parseJsonText(previous);
        if (!existing || typeof existing !== "object" || Array.isArray(existing)) throw Error("配置读不出来");
        current = Number(existing.savedAt) || 0;
        if (body.base !== undefined && current > (Number(body.base) || 0)) {
          const { 言: _mark, savedAt: _savedAt, ...config } = existing;
          return sendJson(res, 409, { error: "配置已在别处更新", config, savedAt: current });
        }
      } catch (error) {
        // 只有正本尚不存在才可立新根；损坏或暂时不可读不等于空配置。
        if (error.code !== "ENOENT") throw error;
      }
      const savedAt = Math.max(Number(body.savedAt) || Date.now(), current + 1);
      const next = JSON.stringify({ 言: "配置", ...body.config, savedAt }, null, 1);
      if (previous && previous !== next) backupConfig(previous);
      writeAtomic(paths().config, next, true, SECRET_MODE);
      return { savedAt };
    },
    error => `配置未能落盘：${errorText(error, 200)}`
  );
  // 把 from 目录里的东西逐层拷进 to：已有的同名文件不覆盖（新根里的为准），返回拷了几个文件、哪些正被占用没拷。skip 里的名字（只看顶层）不拷。
  // 不用 fs.cpSync：Node 22 在 Windows 上拿它拷中文路径会把目录名拷成乱码、进程随之崩掉。
  // 只允许游目被占用的文件跳过：核心数据复制失败时不提交迁移。
  function copyInto(from, to, skip = new Set()) {
    const busy = [],
      links = [];
    if (!from || !fs.existsSync(from) || path.resolve(from).toLowerCase() === path.resolve(to).toLowerCase())
      return { count: 0, busy, links };
    if (inside(from, to)) throw Error("目标目录不能位于来源目录内");
    let count = 0;
    const walk = (source, target, top) => {
      fs.mkdirSync(target, { recursive: true });
      for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
        if (top && skip.has(entry.name)) continue;
        const a = path.join(source, entry.name),
          b = path.join(target, entry.name);
        if (entry.isDirectory()) walk(a, b, false);
        else if (entry.isFile() && !fs.existsSync(b))
          try {
            fs.copyFileSync(a, b);
            count += 1;
          } catch (error) {
            const relative = path.relative(from, a);
            if (relative.split(path.sep)[0] !== "游目" || !["EBUSY", "EPERM", "EACCES"].includes(error.code)) throw error;
            busy.push(relative);
          }
        // 目录联接、符号链接（以及管道之类）既不是文件也不是目录：不跟进去，但要说出来。
        // 静默跳过等于告诉用户「旧处可以删了」，删完这些引用就没了（见报告 03）
        else if (!entry.isFile() && !entry.isDirectory()) links.push(path.relative(from, a));
      }
    };
    walk(from, to, true);
    return { count, busy, links };
  }
  // 尚未保存过配置的根可能只有初始化目录和本地环境；这两处都没有核心数据时，切回不必搬任何文件。
  function freshShell(dir) {
    if (!fs.existsSync(dir)) return true;
    const names = new Set(["对话", "卷宗", "附件", "工作", "技能"]);
    return fs.readdirSync(dir, { withFileTypes: true }).every(entry => {
      if (!entry.isDirectory()) return false;
      if (entry.name === "环境") return true;
      return names.has(entry.name) && fs.readdirSync(path.join(dir, entry.name)).length === 0;
    });
  }
  // 换位置：parent 本身是 .yan 就用它，否则取其下的 .yan。有配置文件就接用，不合并旧根；
  // 否则拷到同级暂存目录，完成后改名；非空无配置且并非两处空壳时拒绝接用。旧处留着；未设 YAN_HOME 时用位置条子记住新根。
  // 从忙态检查到换好根全程同步，环境作业不能插进来。
  const handleMove = scopedRoute(
    body => {
      const parent = path.resolve(expandHome(body.parent));
      if (!body.parent || !path.isAbsolute(expandHome(body.parent))) throw Error("存储位置需填写完整的绝对路径");
      const next = path.basename(parent).toLowerCase() === ".yan" ? parent : path.join(parent, ".yan");
      if (sameRoot(next)) return { ...describe(), moved: false };
      if (inside(root, next)) throw Error("新存储位置不能位于当前存储目录内");
      // 有对话正作答（哪一页都算）：拷到一半它还往旧处写，搬过去的就缺了这一截；等答完再换
      const busy = working();
      if (busy) throw Error(`${busy} 段对话正在作答，等答完再换`);
      // 后台指令还在跑也一样：它的工作目录多半就在存储根里（没绑目录时是 工作/），拷完照旧往旧处写；
      // 而旧处是叫人自行删去的，删了它就没处落笔了。等它结束再换（见 server/work/shell.js 的 backgroundRunning）
      if (background()) throw Error("有后台指令还在跑，等它结束再换");
      if (environment()) throw Error("有环境作业还在跑，等它结束再换");
      // 先认领新处，失败时旧处的锁与运行状态均不动。
      const nextRelease = acquire(next),
        previous = root;
      let existing = false,
        locked = [],
        skippedLinks = [],
        adoptedConfig = null;
      try {
        // 把已接收、尚未落盘的用量等批次先交代在旧根；后面拷贝与切换全程同步。
        beforeMove();
        // 接用已有根前先读稳配置，并将同一份交给页面；不能切根后把读取失败当作空配置。
        adoptedConfig = readConfig(path.join(next, CONFIG_FILE));
        existing = adoptedConfig.config !== null;
        const emptyShells = !existing && fs.existsSync(next) && freshShell(root) && freshShell(next);
        if (!existing && !emptyShells) {
          // 不把尚未拷全的配置暴露在目标路径。空目标可接用；非空而无配置的目录不贸然覆盖。
          if (fs.existsSync(next) && fs.readdirSync(next).length) throw Error("目标存储目录非空且没有配置，请选空目录");
          fs.mkdirSync(path.dirname(next), { recursive: true });
          const stage = fs.mkdtempSync(path.join(path.dirname(next), ".yan-move-"));
          try {
            // 环境不拷：虚拟环境里记着绝对路径，搬过去就坏了；到新处重新准备
            ({ busy: locked, links: skippedLinks } = copyInto(root, stage, new Set(["位置.json", "环境"])));
            if (fs.existsSync(next)) fs.rmdirSync(next);
            fs.renameSync(stage, next);
          } finally {
            fs.rmSync(stage, { recursive: true, force: true });
          }
        }
        root = next;
        ensureRoot();
        if (!process.env.YAN_HOME) writePointer(root);
      } catch (error) {
        // 建目录、读配置或写位置条子失败：把根退回去，这一段会话里配置、对话、卷宗才不会一个在新处一个在旧处。
        root = previous;
        nextRelease();
        throw error;
      }
      release();
      release = nextRelease;
      revision += 1;
      onMove();
      return {
        ...describe(),
        moved: true,
        adopted: existing,
        ...(existing ? { adoptedConfig } : {}),
        previous,
        busy: locked.slice(0, 20),
        busyCount: locked.length,
        links: skippedLinks.slice(0, 20),
        linkCount: skippedLinks.length
      };
    },
    error => `存储位置未能更换：${errorText(error, 200)}`
  );
  function draftAttachmentRefs() {
    const file = paths().config,
      ids = new Set();
    let config;
    try {
      config = parseJsonText(fs.readFileSync(file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return ids;
      throw error;
    }
    if (!config || typeof config !== "object" || Array.isArray(config)) throw Error("配置读不出来");
    for (const draft of Object.values(config?.drafts || {}))
      for (const attachment of draft?.attachments || []) if (attachment?.id) ids.add(String(attachment.id));
    return ids;
  }
  return {
    paths,
    draftAttachmentRefs,
    sameRoot,
    claimRoot,
    releaseRoot,
    describe,
    ensureRoot,
    scopedRoute,
    routes: {
      "POST /api/store/config/load": handleConfigLoad,
      "POST /api/store/config/save": handleConfigSave,
      "POST /api/store/move": handleMove
    }
  };
};
