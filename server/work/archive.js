// 言 · 桥接 · 卷宗目录的接口：列、收、取、挪（兼改名）、删、新建夹、以本机程序打开，清草稿
// 由 server/work/index.js 装配；接口随执事一并登记
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const createLocks = require("./locks.js");
const { sendJson, jsonRoute, errorText, uniqueStamp, sendFile, openWithSystem, receiveUpload } = require("../http.js");
const { reveal } = require("../platform.js");
const {
  SCRATCH_DIR,
  WORK_SKIP,
  resolveWorkdir,
  resolveFile,
  describeFsError,
  resolveInside,
  pathIsInside,
  relPath,
  canonicalPath,
  assertNoEscapingLink
} = require("./paths.js");
const sandbox = require("../sandbox.js");

module.exports = function createArchive({
  archiveHome,
  playable,
  lockFile = createLocks().lockFile,
  scratchBusy = () => false,
  storeRoot = null
}) {
  const failed = error => errorText(error, 300);
  // ---- 卷宗目录：页面上的卷宗即这一目录的视图。列出可见文件与子目录（跳过隐藏项、链接，受文件与目录合计条目上限约束），收入 / 取出 / 挪动 / 移出都限定在目录内 ----
  const ARCHIVE_LIST_LIMIT = 3000,
    ARCHIVE_FILE_LIMIT = 256 * 1024 * 1024;
  // 卷宗根：请求里带 root 就用它（须是完整限定的绝对路径，与工作目录同一套规矩），否则默认位置。
  // 不存在时只有真要往里放东西的（新建夹、收入）才建：读的请求建目录，随便问一个路径就在磁盘上留下空夹
  async function archiveRoot(raw, { create = false } = {}) {
    const root = String(raw || "").trim() ? resolveWorkdir(raw) : archiveHome();
    const existing = await fs.promises.stat(root).catch(() => null);
    if (existing && !existing.isDirectory()) throw Error(`卷宗路径已被文件占用：${root}`);
    if (!existing && create)
      await fs.promises.mkdir(root, { recursive: true }).catch(error => {
        throw Error(describeFsError(error, root));
      });
    return root;
  }
  // 已有件按原名寻址：路径原样交给 resolveInside，不 trim——允许末尾空格的文件系统上，
  // 「report 」与「report」可以是两件（文件与夹），裁掉空格就落到另一件上。
  // 新名字的清理由 cleanName 管，两件事分开。
  function archivePath(root, raw) {
    const rel = String(raw ?? "");
    if (!rel.trim()) throw Error("请给出文件路径");
    return resolveInside(root, rel);
  }
  // 卷宗是资料库，构建产物也可收藏；工作区另按代码目录的规则筛选。
  /** @param {import("node:fs").Dirent} entry */
  const archiveVisible = entry => !entry.name.startsWith(".") && !entry.isSymbolicLink();
  // 工作区只数子夹的直属项，不读文件内容、不继续下钻；读不到的数量留空，不冒充空夹。
  async function folderFacts(full, visible = archiveVisible) {
    const stat = await fs.promises.lstat(full).catch(() => null);
    if (!stat?.isDirectory()) return {};
    const modifiedAt = stat.mtime.toISOString(),
      entries = await fs.promises.readdir(full, { withFileTypes: true }).catch(() => null);
    if (!entries) return { modifiedAt };
    let files = 0,
      folders = 0;
    for (const entry of entries) {
      if (!visible(entry)) continue;
      if (entry.isDirectory()) folders++;
      else files++;
    }
    return { modifiedAt, files, folders };
  }
  // 子目录也要列：空的夹同样是一层，页面上要能看见、能把文件拖进去
  async function walkArchive(root, dir, out, dirs, shallow = false, visible = archiveVisible) {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(error => {
      // 工作区正站在这一层：读不了不能画成空夹。卷宗全树仍可略过读不到的层。
      if (shallow) throw Error(describeFsError(error, dir));
      return [];
    });
    for (const entry of entries) {
      if (out.length + dirs.length >= ARCHIVE_LIST_LIMIT) return;
      if (!visible(entry)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        dirs.push({ path: relPath(root, full), name: entry.name });
        if (!shallow) await walkArchive(root, full, out, dirs, false, visible);
        continue;
      }
      const stat = await fs.promises.stat(full).catch(() => null);
      if (!stat) continue;
      out.push({ path: relPath(root, full), name: entry.name, size: stat.size, modifiedAt: stat.mtime.toISOString() });
    }
  }
  // 草稿占了多少：目录数与字节数，卷宗页上给用户一个数
  async function measureScratch(root) {
    const base = path.join(root, SCRATCH_DIR);
    const limit = 5000;
    let bytes = 0,
      files = 0,
      count = 0,
      visited = 0;
    const walk = async (dir, top = false) => {
      for (const entry of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (visited >= limit) return;
        if (entry.isSymbolicLink()) continue;
        visited += 1;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (top) count += 1;
          if (visited < limit) await walk(full);
        } else {
          files += 1;
          bytes += await fs.promises
            .stat(full)
            .then(s => s.size)
            .catch(() => 0);
        }
      }
    };
    await walk(base, true);
    return { count, files, bytes, truncated: visited >= limit };
  }
  const handleArchiveList = jsonRoute(async body => {
    const root = await archiveRoot(body.root);
    const out = [],
      dirs = [];
    // depth: 1 只列这一层（游目的工作区：看一处代码目录不必为看一层把整棵树都走一遍）。
    // 路径仍相对根，这一层的就是名字本身
    const shallow = Number(body.depth) === 1;
    // 工作区看代码目录：项目点文件照列，仍略过言的运行数据与忽略目录。
    // .yan 照列（2026-12-02 用户提）：隔着它才看得见目录记忆与图，想读的时候不必另开一条路；里面只有几份小文本，不拖慢列表
    const workspace = shallow && body.workspace === true,
      /** @type {(entry: import("node:fs").Dirent) => boolean} */
      visible = workspace
        ? entry => !entry.isSymbolicLink() && entry.name !== SCRATCH_DIR && !(entry.isDirectory() && WORK_SKIP.has(entry.name))
        : archiveVisible;
    await walkArchive(root, root, out, dirs, shallow, visible);
    if (shallow) {
      dirs.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
      // 不逐夹发请求，也不无界并行：只在这一趟列目录里，小批读一次子夹的目录项。
      // 数量只是附注：不给慢盘上的子目录拖住整份列表。超预算留空，不冒充空夹。
      const deadline = Date.now() + 1500;
      for (let i = 0; i < Math.min(dirs.length, 256) && Date.now() < deadline; i += 16) {
        const batch = dirs.slice(i, i + 16);
        let timer;
        try {
          const facts = await Promise.race([
            Promise.all(batch.map(dir => folderFacts(path.join(root, dir.path), visible))),
            /** @type {Promise<null>} */ (
              new Promise(resolve => {
                timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
              })
            )
          ]);
          if (!facts) break;
          batch.forEach((dir, j) => Object.assign(dir, facts[j]));
        } finally {
          clearTimeout(timer);
        }
      }
    }
    out.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    return {
      archive: root,
      entries: out,
      dirs,
      truncated: out.length + dirs.length >= ARCHIVE_LIST_LIMIT,
      // 只在明确不需要草稿统计时省去这一趟，响应也不带 scratch
      ...(body.scratch === false ? {} : { scratch: await measureScratch(root) })
    };
  }, failed);
  // 问这一处是什么（目录 / 文件 / 没有），不列不读；单件与工作区改动面共用判据。
  async function statArchivePath(raw) {
    const target = resolveFile(raw);
    try {
      const stat = await fs.promises.stat(target);
      return {
        kind: stat.isDirectory() ? "dir" : "file",
        path: target,
        name: path.basename(target),
        size: stat.size,
        modifiedAt: stat.mtime.toISOString()
      };
    } catch (error) {
      // 没有权限等错误不是文件已被删除；只有路径不存在才报 missing。
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return { kind: "missing", path: target };
      throw error;
    }
  }
  const handleArchiveStat = jsonRoute(async body => {
    const { paths } = body;
    if (paths === undefined) return statArchivePath(body.path);
    if (!Array.isArray(paths) || paths.length > 16) throw Error("每批文件路径须为数组，至多 16 件");
    // 按传入次序回报。留一点时间给过桥：到点只把仍未回的留空，不赔上别件已有的结果。
    const entries = paths.map(() => null);
    let timer;
    try {
      await Promise.race([
        Promise.all(
          paths.map(async (item, i) => {
            entries[i] = await statArchivePath(item).catch(error => ({ kind: "unreadable", error: failed(error) }));
          })
        ),
        new Promise(resolve => {
          timer = setTimeout(resolve, 7000);
        })
      ]);
      return { entries: entries.slice() };
    } finally {
      clearTimeout(timer);
    }
  }, failed);
  // 清草稿：给了 id 只清那段对话的，否则整个 .草稿 目录
  const handleArchiveClean = jsonRoute(async body => {
    const root = await archiveRoot(body.root),
      id = body.id === undefined ? "" : body.id;
    if (typeof id !== "string" || (id !== "" && !/^[A-Za-z0-9_-]+$/.test(id))) throw Error("无效的草稿编号");
    const target = id ? path.join(root, SCRATCH_DIR, id) : path.join(root, SCRATCH_DIR);
    // 根或草稿目录尚不存在时仍是无害的清理；不应为了检查而建目录。
    const scratch = path.join(root, SCRATCH_DIR);
    // 整体清理不是删对话：长活可能还在用中间文件，复用租约及后台指令的运行状态。
    if (!id && scratchBusy()) throw Error("有对话或后台指令正在运行，暂不能清理全部草稿");
    const stat = await fs.promises.lstat(scratch).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (stat) {
      // 草稿根不得借链接指向别处（即使仍在卷宗内，也不能当作草稿递归删）。
      if (stat.isSymbolicLink()) throw Error("草稿目录不能是链接");
      await assertNoEscapingLink(root, target);
    }
    if (!id) {
      // 摘下之前再核一次忙态：检查到这里之间让出过事件循环的话，新开工的对话可能刚建起草稿根。
      if (stat && scratchBusy()) throw Error("有对话或后台指令正在运行，暂不能清理全部草稿");
      if (stat) {
        // 检查与摘下目录之间不让出事件循环。新开工可建立新的草稿根，递归删除只碰摘下的旧目录。
        const detached = path.join(root, `.yan-scratch-${uniqueStamp()}.tmp`);
        try {
          fs.renameSync(target, detached);
        } catch (error) {
          throw Error(describeFsError(error, SCRATCH_DIR));
        }
        await fs.promises.rm(detached, { recursive: true, force: true, maxRetries: 2 }).catch(error => {
          throw Error(describeFsError(error, detached));
        });
      }
      // 清掉先前半途失败留下的临时卸下目录，免得越攒越多且界面不可见。
      // 放在摘下旧草稿之后：这一段可能读一阵、退避重试，夹在忙态检查与 rename 之间会放大误删新草稿的窗口。
      const entries = await fs.promises.readdir(root, { withFileTypes: true }).catch(() => []);
      for (const entry of entries)
        if (/^\.yan-scratch-.*\.tmp$/.test(entry.name) && entry.isDirectory()) {
          const orphan = path.join(root, entry.name);
          await fs.promises.rm(orphan, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
        }
    } else if (stat)
      await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 2 }).catch(error => {
        throw Error(describeFsError(error, SCRATCH_DIR));
      });
    return { cleaned: id || SCRATCH_DIR };
  }, failed);
  // 落在卷宗里的哪一层：dir 为空即根；给了就须在目录之内，不经链接出界
  async function archiveDirOf(root, raw) {
    const rel = String(raw || "").trim();
    if (!rel) return root;
    const dir = resolveInside(root, rel);
    await assertNoEscapingLink(root, dir);
    const stat = await fs.promises.stat(dir).catch(() => null);
    if (!stat?.isDirectory()) throw Error(`卷宗里没有这一层：${rel}`);
    return dir;
  }
  // 同名不覆盖，另取「名 (2).扩展名」。每个候选名在写锁内检查与落笔，rename 也不会因同时挪入而互盖。
  // 明着改名（exact）遇同名就报错，不替用户另取名。
  async function placeFree(dir, name, make, exact = false) {
    const extension = path.extname(name),
      stem = name.slice(0, name.length - extension.length);
    for (let n = 1; ; n++) {
      const target = path.join(dir, n === 1 ? name : `${stem} (${n})${extension}`);
      const release = await lockFile(target);
      try {
        await make(target);
        return target;
      } catch (error) {
        if (error.code !== "EEXIST" || exact) throw error;
      } finally {
        release();
      }
    }
  }
  async function describeItem(root, target) {
    const stat = await fs.promises.stat(target);
    return {
      path: relPath(root, target),
      name: path.basename(target),
      ...(stat.isDirectory() ? { dir: true } : { size: stat.size }),
      modifiedAt: stat.mtime.toISOString()
    };
  }
  // 收入卷宗：原件直传（见 http.js 的 receiveUpload），说明是 { root, dir, name }。先收进那一层里的一个点开头的临时文件
  // （列卷宗时当隐藏项跳过），收全了再在写锁里挪成不重名的正名
  async function handleArchivePut(req, res) {
    let temp = "";
    try {
      let root, dir, name;
      const received = await receiveUpload(req, ARCHIVE_FILE_LIMIT, async head => {
        root = await archiveRoot(head?.root, { create: true });
        // 点开头的（.gitignore、标题是「.NET 8」的导出）列卷宗时当隐藏项跳过，收进来就再也看不见、删不掉：去掉首尾的点与空格，与改名同一个规矩
        name = path.basename(String(head?.name || "").trim()).replace(/^[. ]+|[. ]+$/g, "") || "未命名文件";
        dir = await archiveDirOf(root, head?.dir);
        return path.join(dir, `.yan-upload-${uniqueStamp()}.tmp`);
      }).catch(error => {
        throw error.tooLarge ? Error(`单个文件不超过 ${ARCHIVE_FILE_LIMIT / 1048576} MB`) : error;
      });
      temp = received.file;
      const target = await placeFree(dir, name, async to => {
        if (fs.existsSync(to)) throw Object.assign(Error("同名已在"), { code: "EEXIST" });
        await fs.promises.rename(temp, to);
      }).catch(error => {
        throw Error(describeFsError(error, name));
      });
      temp = "";
      sendJson(res, 200, await describeItem(root, target));
    } catch (error) {
      if (temp) fs.rmSync(temp, { force: true });
      if (!res.headersSent) sendJson(res, 400, { error: failed(error) });
    }
  }
  // 取出：GET /api/archive/file?file=<绝对路径>，页面用它做缩略图、预览、置于案上与下载；?download=1 时让浏览器另存。
  // 一件文件只认一条绝对路：页面曾传根与根下的路两样，漏了根就悄悄到卷宗里找（见 src/13-files/15-refs.js）
  async function handleArchiveFile(req, res) {
    try {
      const query = new URL(req.url, "http://127.0.0.1").searchParams;
      const file = resolveFile(query.get("file")),
        name = path.basename(file),
        download = !!query.get("download");
      await sendFile(req, res, download ? file : await playable(req, file, name), { name, download });
    } catch (error) {
      sendJson(res, 404, { error: failed(error) });
    }
  }
  // 卷宗里的一项（文件或夹）：须在目录之内、不是根本身、不经链接出界；存储根里那几样与整个根也不动——
  // 写它们早被拒（见 server/work/index.js 的 targetOf），改名与删除若放行，同一个文件就换条路丢了
  async function archiveItem(root, raw, kind = "") {
    const target = archivePath(root, raw);
    if (target === root) throw Error("不能动卷宗根本身");
    await assertNoEscapingLink(root, target);
    const storage = storeRoot ? storeRoot() : "";
    if (storage) {
      // 链接解出来的实际路径也可能是存储根（根本身就可能是链接），与 targetOf 一样两道都核
      const real = await canonicalPath(target).catch(() => target),
        realStorage = await canonicalPath(storage).catch(() => storage),
        guarded =
          sandbox.screenStorePath(target, storage) ||
          sandbox.screenStoreRoot(target, storage) ||
          sandbox.screenStorePath(real, storage) ||
          sandbox.screenStoreRoot(real, storage) ||
          sandbox.screenStorePath(real, realStorage) ||
          sandbox.screenStoreRoot(real, realStorage);
      if (guarded) throw Error(guarded);
    }
    const stat = await fs.promises.stat(target).catch(() => null);
    if (!stat) throw Error(`卷宗里没有这一项：${raw}`);
    // 确认框按当时看到的那一件提问；此刻它换成了别的类型就不动——按裁剪或错认的类型删，会落到另一件上
    if (kind === "dir" && !stat.isDirectory()) throw Error(`「${raw}」此刻不是文件夹，与确认时不同`);
    if (kind === "file" && !stat.isFile()) throw Error(`「${raw}」此刻不是文件，与确认时不同`);
    return { target, stat };
  }
  // 名字只取一段：斜杠与 Windows 不认的字符去掉；卷宗默认去掉首尾的点与空格（点起头的卷宗页不列），工作区改名/建夹许留开头的点（如 .gitignore）
  function cleanName(raw, allowDot = false) {
    const name = String(raw || "")
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "")
      .trim()
      .replace(allowDot ? /^[ ]+|[ ]+$/g : /^[. ]+|[. ]+$/g, "");
    if (!name || name === "." || name === "..") throw Error("名字无效");
    return name;
  }
  // 挪与改名是一回事：path 挪进 dir 那一层（缺省即原层），name 给了就换名。文件与夹一样挪。
  // 拖着挪（只给 dir）遇同名另取名；明着改名（给了 name）遇同名则报错，不悄悄换成别的名字
  const handleArchiveMove = jsonRoute(async body => {
    const root = await archiveRoot(body.root),
      { target: from, stat } = await archiveItem(root, body.path);
    const dir = body.dir === undefined ? path.dirname(from) : await archiveDirOf(root, body.dir);
    if (stat.isDirectory() && pathIsInside(from, dir)) throw Error("夹不能挪进它自己里头");
    const renaming = body.name !== undefined,
      name = renaming ? cleanName(body.name, body.workspace === true) : path.basename(from);
    const wanted = path.join(dir, name);
    if (wanted === from) return describeItem(root, from);
    // 只在 Windows 走仅改大小写的特例；其他平台仍走一般同名检查。
    const sameFile = process.platform === "win32" && wanted.toLowerCase() === from.toLowerCase();
    const to = await placeFree(
      dir,
      name,
      async to => {
        if (!sameFile && fs.existsSync(to)) throw Object.assign(Error(), { code: "EEXIST" });
        await fs.promises.rename(from, to);
      },
      renaming
    ).catch(error => {
      if (renaming && error.code === "EEXIST") throw Error(`这一层已有「${name}」`);
      throw Error(describeFsError(error, String(body.path)));
    });
    return describeItem(root, to);
  }, failed);
  // 删：文件直接删，夹连同里头的一并删；kind 带着确认时的那一类（页面知道选的是件还是夹），对不上即停
  const handleArchiveRemove = jsonRoute(async body => {
    const root = await archiveRoot(body.root),
      kind = body.kind === "dir" ? "dir" : body.kind === "file" ? "file" : "",
      { target, stat } = await archiveItem(root, body.path, kind);
    await (stat.isDirectory() ? fs.promises.rm(target, { recursive: true, maxRetries: 2 }) : fs.promises.unlink(target)).catch(error => {
      throw Error(describeFsError(error, String(body.path)));
    });
    return { removed: relPath(root, target) };
  }, failed);
  // 新建夹：落在 dir 那一层；同名已有就给所选名字加序号（exact 时遇同名直接报错）
  const handleArchiveMkdir = jsonRoute(async body => {
    const root = await archiveRoot(body.root, { create: true }),
      name = cleanName(body.name || "新建夹", body.workspace === true),
      exact = body.exact === true,
      target = await placeFree(await archiveDirOf(root, body.dir), name, to => fs.promises.mkdir(to), exact).catch(error => {
        if (exact && error.code === "EEXIST") throw Error(`这一层已有「${name}」`);
        throw Error(describeFsError(error, String(body.name || "")));
      });
    return describeItem(root, target);
  }, failed);
  // 以本机程序打开（或在文件管理器中显出）：预览认不得的、或只看得到结构的，交给系统的默认程序看原样
  const handleArchiveOpen = jsonRoute(async body => {
    const file = resolveFile(body.file);
    if (!(await fs.promises.stat(file).catch(() => null))) throw Error(`没有这一件：${file}`);
    if (body.reveal) reveal(file);
    else openWithSystem(file);
    return { opened: file };
  }, failed);
  return {
    "POST /api/archive/list": handleArchiveList,
    "POST /api/archive/stat": handleArchiveStat,
    "POST /api/archive/open": handleArchiveOpen,
    "POST /api/archive/put": handleArchivePut,
    "POST /api/archive/move": handleArchiveMove,
    "POST /api/archive/remove": handleArchiveRemove,
    "POST /api/archive/mkdir": handleArchiveMkdir,
    "POST /api/archive/clean": handleArchiveClean,
    "GET /api/archive/file": handleArchiveFile
  };
};
