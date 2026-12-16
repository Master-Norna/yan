// 言 · 桥接 · 技能：照 Claude Code 的写法认技能——一个目录里有 SKILL.md 即一份技能，头上 name / description 两项，其余文件随它走。
// 只认存储根/技能一处：别处（~/.claude/skills、项目里、网上）的要用就拷进来——人拷或模型拷都行，不另认几处目录、不设开合。
// 列：各技能的名字、说明、目录与目录里的文件；读：只读列得出的技能目录之内的文件，不经链接出界；取原件（预览器看附件用）；
// 开：以本机文件管理器打开技能目录，或以本机程序打开技能里的一件、一夹；存、删；切只凭点名。页面怎么用见 src/15-tools/42-skills.js
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { jsonRoute, errorText, sendJson, sendFile, openWithSystem } = require("./http.js");
const { openPath, reveal } = require("./platform.js");
const { WORK_SKIP, resolveInside, pathIsInside, relPath, describeFsError } = require("./work/paths.js");
// 取仓库内随包发布的纯解析器；不加载用户存储根里的技能脚本。
const { parseSkill } = require("../skills/skill-creator/scripts/frontmatter.cjs");
const createLocks = require("./work/locks.js");
const writeTextAtomic = require("./work/atomic.js");

const SKILL_FILE = "SKILL.md";
// 技能放在几层之内：拷进来的可能隔着一两层（某组/某技能/SKILL.md）
// 列文件的上限：docx 这类一份就带一百多件规范文件，宽着点；设置页按夹收拢，不怕长
const SKILL_DEPTH = 3,
  SKILL_FILE_LIMIT = 1000,
  SKILL_READ_LIMIT = 2 * 1024 * 1024,
  DESCRIPTION_LIMIT = 1024;

// 主文件必须是普通文件：目录可以是人主动接入的链接，主文件本身不另经链接。
async function skillMain(dir, sizeLimit = true) {
  const file = path.join(dir, SKILL_FILE),
    stat = await fs.promises.lstat(file).catch(() => null);
  return stat?.isFile() && (!sizeLimit || stat.size <= SKILL_READ_LIMIT) ? file : null;
}

// 随言带来的几份（仓库 skills/）拷进技能目录后记在这里：人删了不再拷回，下一版新添的照拷
const BUNDLED_LEDGER = ".言自带";

// 递归拷一个目录：fs.cp 在 Windows 上拷到中文路径会把名字拷乱
async function copyDir(from, to) {
  await fs.promises.mkdir(to, { recursive: true });
  for (const entry of await fs.promises.readdir(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name),
      dest = path.join(to, entry.name);
    if (entry.isDirectory()) await copyDir(src, dest);
    else if (entry.isFile()) await fs.promises.copyFile(src, dest);
  }
}

module.exports = function createSkills({ skillsHome, bundled = "", route = jsonRoute }) {
  const failed = error => errorText(error, 300);
  let active = 0;
  const { lockFile } = createLocks();
  const scopedWrite = handle =>
    route(async body => {
      active += 1;
      let release;
      try {
        // 改名、删除与自带初始化会动目录；同一技能根的结构操作共用一把锁。
        release = await lockFile(skillsHome());
        return await handle(body);
      } finally {
        release?.();
        active -= 1;
      }
    }, failed);
  // 随言带来的：每个技能目录头一回列技能时拷一次。没给过的才拷，同名的已在（人自己的、改过的）不动，只记作给过
  const seeding = new Map();
  function seedBundled(home) {
    if (!bundled) return;
    const pending = seeding.get(home);
    if (pending) return pending;
    const next = seed(home).catch(error => {
      seeding.delete(home);
      throw error;
    });
    seeding.set(home, next);
    return next;
  }
  async function seed(home) {
    const ledger = path.join(home, BUNDLED_LEDGER);
    const stat = await fs.promises.lstat(ledger).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (stat && !stat.isFile()) throw Error("技能登记文件不是普通文件");
    const given = new Set((stat ? await fs.promises.readFile(ledger, "utf8") : "").split(/\r?\n/).filter(Boolean)),
      fresh = (await fs.promises.readdir(bundled, { withFileTypes: true }).catch(() => [])).filter(
        entry => entry.isDirectory() && !given.has(entry.name)
      );
    if (!fresh.length) return;
    const have = new Set((await listSkills(home, false)).map(skill => skill.name.toLowerCase()));
    for (const entry of fresh) {
      const to = path.join(home, entry.name);
      if (!have.has(entry.name.toLowerCase()) && !(await fs.promises.lstat(to).catch(() => null))) {
        const temporary = await fs.promises.mkdtemp(path.join(home, ".skill-"));
        try {
          await copyDir(path.join(bundled, entry.name), temporary);
          // 复制期间若人已放进同名目录，不覆盖。
          if (!(await fs.promises.lstat(to).catch(() => null))) await fs.promises.rename(temporary, to);
        } finally {
          await fs.promises.rm(temporary, { recursive: true, force: true });
        }
      }
      given.add(entry.name);
      await writeTextAtomic(ledger, `${[...given].join("\n")}\n`, undefined, undefined);
    }
  }
  // 链进来的技能目录也认（常见把仓库里的技能链进来），只是不再往下钻点开头的与 node_modules 之类
  async function findSkillDirs(dir, depth, out) {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
    if (depth > 0 && (await skillMain(dir, false))) return void out.push(dir);
    if (depth >= SKILL_DEPTH) return;
    for (const entry of entries) {
      if (entry.name.startsWith(".") || WORK_SKIP.has(entry.name)) continue;
      const full = path.join(dir, entry.name),
        stat = entry.isSymbolicLink() ? await fs.promises.stat(full).catch(() => null) : entry;
      if (stat?.isDirectory()) await findSkillDirs(full, depth + 1, out);
    }
  }
  // 每层先列件、后进夹：附属多到截断时，SKILL.md 与顶层的参考不被深处的素材挤掉
  async function listFiles(root, dir, out) {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort(
      (a, b) => Number(b.name === SKILL_FILE) - Number(a.name === SKILL_FILE) || Number(a.isDirectory()) - Number(b.isDirectory())
    )) {
      if (out.length >= SKILL_FILE_LIMIT) return;
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!WORK_SKIP.has(entry.name)) await listFiles(root, full, out);
        continue;
      }
      const stat = await fs.promises.stat(full).catch(() => null);
      if (stat?.isFile()) out.push({ path: relPath(root, full), size: stat.size, modifiedAt: stat.mtime.toISOString() });
    }
  }
  // 同名的（隔层拷进来两份）按目录次序先到的为准
  async function listSkills(home = skillsHome(), includeFiles = true) {
    const realHome = includeFiles ? await fs.promises.realpath(home).catch(() => null) : null;
    const skills = [],
      seen = new Set(),
      dirs = [];
    await findSkillDirs(home, 0, dirs);
    for (const skillDir of dirs.sort()) {
      const main = await skillMain(skillDir, false);
      if (!main) continue;
      const text = await fs.promises.readFile(main, "utf8").catch(() => null);
      if (text === null) continue;
      const { meta, body } = parseSkill(text),
        name = (meta.name || path.basename(skillDir)).trim();
      if (!name || seen.has(name.toLowerCase())) continue;
      seen.add(name.toLowerCase());
      const files = [];
      if (includeFiles) await listFiles(skillDir, skillDir, files);
      // 头上另认 Claude Code 的两项：disable-model-invocation 只凭人点名、不进模型的目录；user-invocable: false 不列进「＋」里供人点名
      skills.push({
        name,
        description: (meta.description || body.split(/\r?\n/).find(line => line.trim() && !line.startsWith("#")) || "")
          .trim()
          .slice(0, DESCRIPTION_LIMIT),
        dir: skillDir,
        files,
        ...(includeFiles && !(await realOwnedDir(realHome, skillDir)) ? { readOnly: true } : {}),
        manual: /^true$/i.test(meta["disable-model-invocation"] || ""),
        hidden: /^false$/i.test(meta["user-invocable"] || "")
      });
    }
    return skills;
  }
  const handleList = scopedWrite(async () => {
    const home = skillsHome();
    // 先建好：设置里指给人看、提示里告诉模型的目录，点开、拷进去都在
    await fs.promises.mkdir(home, { recursive: true }).catch(() => {});
    // 内置复制失败不遮住人已有的技能；下次列表重新尝试。
    await seedBundled(home)?.catch(() => {});
    return { home, skills: await listSkills(home) };
  });
  const handleOpen = scopedWrite(async () => {
    const home = skillsHome();
    await fs.promises.mkdir(home, { recursive: true });
    openPath(home);
    return { opened: home };
  });
  // 技能里的一项：dir 须是此刻列得出的某份技能，path 在它之内、不经链接出界（path 空即技能目录本身）
  async function skillItem(dir, raw) {
    const skill = (await listSkills(skillsHome(), false)).find(item => item.dir === String(dir || ""));
    if (!skill) throw Error(`没有这份技能：${dir}`);
    const rel = String(raw || "").trim(),
      target = rel ? resolveInside(skill.dir, rel) : skill.dir,
      [realDir, real] = await Promise.all([fs.promises.realpath(skill.dir), fs.promises.realpath(target)]).catch(error => {
        throw Error(describeFsError(error, rel));
      });
    if (!pathIsInside(realDir, real)) throw Error(`路径经过链接越出了技能目录：${rel}`);
    return { skill, target, real, stat: await fs.promises.stat(real) };
  }
  // 读一件：SKILL.md 去掉头上那段（名字与说明目录里已给过）
  const handleRead = route(async body => {
    const { skill, target, real, stat } = await skillItem(body.dir, String(body.path || "").trim() || SKILL_FILE);
    if (!stat.isFile()) throw Error(`不是文件：${body.path}`);
    if (stat.size > SKILL_READ_LIMIT) throw Error(`文件过大（${Math.round(stat.size / 1024)} KB）`);
    const text = await fs.promises.readFile(real, "utf8"),
      main = path.relative(skill.dir, target).toLowerCase() === SKILL_FILE.toLowerCase();
    return { text: main ? parseSkill(text).body.trim() : text };
  }, failed);
  // 原件直取：GET /api/skills/raw?dir=…&path=…，设置里点一件附件进预览器看（图、PDF、网页同卷宗一样交给浏览器）
  async function handleRaw(req, res) {
    try {
      const query = new URL(req.url, "http://127.0.0.1").searchParams,
        { real, stat } = await skillItem(query.get("dir"), query.get("path"));
      if (!stat.isFile()) throw Error(`不是文件：${query.get("path")}`);
      await sendFile(req, res, real, { name: path.basename(real), download: !!query.get("download") });
    } catch (error) {
      sendJson(res, 404, { error: failed(error) });
    }
  }
  // 以本机程序打开一件（脚本这类不在此跑，改在资源管理器里选中它），一夹就在资源管理器里打开
  const handleOpenItem = route(async body => {
    const { real, stat } = await skillItem(body.dir, body.path);
    if (stat.isDirectory()) openPath(real);
    else
      try {
        openWithSystem(real);
      } catch {
        reveal(real);
        return { revealed: real };
      }
    return { opened: real };
  }, failed);
  async function realOwnedDir(realHome, dir) {
    const realDir = realHome && (await fs.promises.realpath(dir).catch(() => null));
    return realDir && realDir !== realHome && pathIsInside(realHome, realDir) ? realDir : null;
  }
  // 某一份：dir 须在技能目录之内、真有 SKILL.md
  async function ownSkillDir(dir, home = skillsHome()) {
    const realHome = await fs.promises.realpath(home).catch(() => null),
      realDir = await realOwnedDir(realHome, path.resolve(String(dir || "")));
    if (!realDir) throw Error(`不在技能目录里：${dir}`);
    if (!(await skillMain(realDir))) throw Error(`没有这份技能：${dir}`);
    return realDir;
  }
  // 存一份（新建或改）：名字即目录名；改名时目录跟着改。头上除名字与说明外别的几项（license 之类）原样留着
  const handleSave = scopedWrite(async body => {
    const name = String(body.name || "").trim(),
      description = String(body.description || "")
        .replace(/\s+/g, " ")
        .trim(),
      text = String(body.body || "").replace(/\r\n?/g, "\n");
    if (!name) throw Error("技能要有名字");
    if (name.length > 64 || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /^\.|[. ]$/.test(name))
      throw Error('名字里不能有 < > : " / \\ | ? *，不以点开头，不以点或空格结尾，至多 64 字');
    if (description.length > DESCRIPTION_LIMIT) throw Error(`何时用至多 ${DESCRIPTION_LIMIT} 字`);
    const root = skillsHome();
    await fs.promises.mkdir(root, { recursive: true });
    const home = await fs.promises.realpath(root),
      from = body.dir ? await ownSkillDir(body.dir, root) : "",
      clash = (await listSkills(root, false)).find(skill => skill.name.toLowerCase() === name.toLowerCase());
    if (clash && (await fs.promises.realpath(clash.dir)) !== from) throw Error(`已有一份叫「${name}」`);
    const old = from ? await fs.promises.readFile(path.join(from, SKILL_FILE), "utf8") : "",
      head = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(old)?.[1] || "",
      // 留下的几项：按「顶格的 key:」分段，name / description 连同它们的续行一并换掉
      kept = head.split(/\r?\n(?=[A-Za-z][\w-]*:)/).filter(entry => entry.trim() && !/^(name|description):/.test(entry));
    const file = `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n${kept.map(entry => `${entry}\n`).join("")}---\n\n${text.trim()}\n`;
    const bytes = Buffer.byteLength(file, "utf8");
    if (bytes > SKILL_READ_LIMIT) throw Error(`文件过大（${Math.round(bytes / 1024)} KB）`);
    let dir = from || path.join(home, name);
    if (!from) {
      // 独占创建：失效链接和并发新建也不能被当作空目录。
      try {
        await fs.promises.mkdir(dir);
      } catch (error) {
        if (error.code === "EEXIST") throw Error(`目录已在：${dir}`);
        throw error;
      }
    }
    // 改名：目录名原本就是旧名字的，跟着改；挪不动（别处占着、正被打开）就留在原处，名字照改
    if (from && path.basename(from) !== name && path.dirname(from) === home) {
      const to = path.join(home, name);
      if (!(await fs.promises.lstat(to).catch(() => null)))
        dir = await fs.promises.rename(from, to).then(
          () => to,
          () => from
        );
    }
    const main = path.join(dir, SKILL_FILE);
    await writeTextAtomic(main, file, undefined, () =>
      fs.promises.readFile(main, "utf8").then(
        current => !!from && current === old,
        error => !from && error.code === "ENOENT"
      )
    );
    return { dir };
  });
  // 只凭点名与否：设置里点那一份的锦囊，就改 SKILL.md 头上 disable-model-invocation 那一行，别处一字不动
  const handleManual = scopedWrite(async body => {
    const file = path.join(await ownSkillDir(body.dir), SKILL_FILE),
      text = await fs.promises.readFile(file, "utf8"),
      eol = text.includes("\r\n") ? "\r\n" : "\n",
      head = /^(﻿?---\r?\n)([\s\S]*?)(\r?\n---[ \t]*)(?=\r?\n|$)/.exec(text),
      flag = "disable-model-invocation: true";
    let next;
    if (head) {
      const lines = head[2].split(/\r?\n(?=[A-Za-z][\w-]*:)/).filter(entry => !/^disable-model-invocation:/.test(entry));
      if (body.manual) lines.push(flag);
      next = head[1] + lines.join(eol) + head[3] + text.slice(head[0].length);
    } else next = body.manual ? `---${eol}${flag}${eol}---${eol}${eol}${text}` : text;
    if (next !== text)
      await writeTextAtomic(file, next, undefined, () => fs.promises.readFile(file, "utf8").then(current => current === text));
    return { manual: !!body.manual };
  });
  // 删一份：整个目录连同附带的脚本与参考（页面先问过人）
  const handleRemove = scopedWrite(async body => {
    const dir = await ownSkillDir(body.dir);
    await fs.promises.rm(dir, { recursive: true, force: true });
    return { removed: dir };
  });
  return {
    parseSkill,
    busy: () => active > 0,
    routes: {
      "POST /api/skills/list": handleList,
      "POST /api/skills/read": handleRead,
      "GET /api/skills/raw": handleRaw,
      "POST /api/skills/open": handleOpen,
      "POST /api/skills/open-item": handleOpenItem,
      "POST /api/skills/save": handleSave,
      "POST /api/skills/manual": handleManual,
      "POST /api/skills/remove": handleRemove
    }
  };
};
