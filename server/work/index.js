// 言 · 桥接的执事接口：工作目录、各接口共用的落点与沙箱筛查、指令与后台指令、目录选择对话框；
// 文件读写见 files.js，列与搜见 find.js，图与指纹见 intent.js，卷宗目录见 archive.js
// 由 server.js 装配：require("./server/work/index.js")({ archiveHome, workHome, toolEnv })
"use strict";
const { jsonRoute, requestSignal, onResponseSettled, stamp, errorText } = require("../http.js");
const fs = require("node:fs");
const path = require("node:path");
const sandbox = require("../sandbox.js");
const paths = require("./paths.js");
const { SCRATCH_DIR, WORK_SKIP, describeFsError, clampNumber, pathIsInside, resolveTarget, assertReachable, relPath } = paths;
const { pick } = require("./picker.js");
const createShell = require("./shell.js");
const createLocks = require("./locks.js");
const createArchive = require("./archive.js");
const createFiles = require("./files.js");
const createFind = require("./find.js");
const createIntent = require("./intent.js");
const createPreview = require("./preview.js");

module.exports = function createWork({
  archiveHome,
  workHome,
  storeRoot = () => "",
  toolEnv,
  playable,
  scratchBusy = () => false,
  bridgePort = 0
}) {
  // ---- 执事模式：给模型一个工作目录，能跑指令、读写文件 ----
  // 指令用本机 shell 在工作目录内起跑；结构化文件工具默认只及目录内，可否访问目录外由权限档位与 roam 一同决定。
  // 请求带 sandbox: true 时做静态筛查并过滤指令环境；macOS 严档在系统有 sandbox-exec 时还限制子进程写盘（见 shell.js）。
  // 存储根保护另计，不随沙箱开关放宽。
  // 执事没给目录时的退路：存储根里的 工作/（workHome()，见 server/store.js），与卷宗、对话同在一处
  // 卷宗：对话没绑工作目录时，模型的工具就落在这里——写出的表格、文档都收在卷宗里；页面上的卷宗即这个目录的视图。
  // 位置在存储根里（archiveHome()，见 server/store.js），随每个请求的 root 传来的也认。
  // 走 failed 的报错说明截到 4000 字
  // 报错原样交给模型（卡片上只露头一句）：放得下一段线索——路径不对时同名的在哪、old 对不上时文件里最像的那一段
  const failed = error => errorText(error, 4000);
  const resolveWorkdir = raw => paths.resolveWorkdir(raw, workHome);
  const {
      WORK_SHELL,
      runShell,
      runForeground,
      releaseForeground,
      startBackground,
      backgroundReport,
      discardBackground,
      checkBackground,
      watchBackground,
      shellRunning,
      backgroundRunning
    } = createShell({
      toolEnv
    }),
    { lockFile } = createLocks();
  // 沙箱分两档：问而后行（或没说档位的请求）用严的；审而后行、径行用宽的——宽档不套严档的文件路径规则，仍保护存储根；指令用宽档筛查（见 server/sandbox.js）
  const looseTier = body => body.permission === "review" || body.permission === "auto";
  const strictBox = body => body.sandbox === true && !looseTier(body);
  // 各文件接口的落点：严的沙箱里不认「全盘」，目录内的机密文件、.git 内部（写）也拦下；宽档与没开沙箱时，「全盘 / 目录内」仍决定可及范围，存储根保护也仍在
  async function targetOf(workdir, body, { write = false } = {}) {
    const boxed = strictBox(body),
      target = resolveTarget(workdir, body.path, body.roam === true && !boxed);
    await assertReachable(workdir, target);
    // 存储根里的配置与登录文件：不论档位与沙箱（见 server/sandbox.js 的 screenStorePath）
    const guarded = sandbox.screenStorePath(target, storeRoot());
    if (guarded) throw Error(guarded);
    if (boxed) {
      const why = sandbox.screenPath(relPath(workdir, target), { write });
      if (why) throw Error(why);
    }
    // 字面路径过关不代表链接的实际目标也过关；存储根自身也可能是链接。
    const real = await paths.canonicalPath(target),
      storage = storeRoot(),
      realStorage = storage ? await paths.canonicalPath(storage) : "";
    const realGuard = sandbox.screenStorePath(real, storage) || sandbox.screenStorePath(real, realStorage);
    if (realGuard) throw Error(realGuard);
    if (boxed) {
      const realRoot = await paths.canonicalPath(workdir),
        why = sandbox.screenPath(relPath(realRoot, real), { write });
      if (why) throw Error(why);
    }
    return target;
  }
  // 路径不对时给一句线索，模型下一回就能找对，不必先列目录：同名的在目录里别处（多半记错了上一层），
  // 不然列出还在的最近一层目录里有什么。沙箱里不借它报出机密文件的名字
  const HINT_SCAN = 4000,
    HINT_LIST = 15;
  async function missingHint(workdir, target, boxed) {
    const name = path.basename(target).toLowerCase(),
      visible = full => !(boxed && sandbox.screenPath(relPath(workdir, full))),
      same = [];
    let seen = 0;
    const walk = async dir => {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (++seen > HINT_SCAN || same.length >= 3) return;
        const full = path.join(dir, entry.name);
        if (entry.name.toLowerCase() === name && visible(full)) same.push(shownPath(workdir, full));
        if (entry.isDirectory() && !entry.isSymbolicLink() && !WORK_SKIP.has(entry.name)) await walk(full);
      }
    };
    if (pathIsInside(workdir, target)) await walk(workdir);
    if (same.length) return `；同名的在：${same.join("、")}`;
    let parent = path.dirname(target);
    while (!(await fs.promises.stat(parent).catch(() => null))?.isDirectory() && path.dirname(parent) !== parent)
      parent = path.dirname(parent);
    const entries = (await fs.promises.readdir(parent, { withFileTypes: true }).catch(() => []))
      .filter(entry => !WORK_SKIP.has(entry.name) && visible(path.join(parent, entry.name)))
      .map(entry => (entry.isDirectory() ? `${entry.name}/` : entry.name));
    if (!entries.length) return "";
    return `；${shownPath(workdir, parent) || "."}/ 下有：${entries.slice(0, HINT_LIST).join("、")}${entries.length > HINT_LIST ? ` 等 ${entries.length} 项` : ""}`;
  }
  // 给页面与模型看的路径：目录之内给相对路径，目录之外给完整路径
  function shownPath(workdir, file) {
    return pathIsInside(workdir, file) ? relPath(workdir, file) : file;
  }
  // 系统的选择框：默认选目录；files 选文件（multiple 可多选）。给路径列表，取消给空列表
  const handleWorkPick = jsonRoute(async body => {
    const result = await pick({ files: !!body.files, multiple: !!body.multiple, current: String(body.current || "").trim() });
    if ("error" in result) throw Error(result.error);
    return { paths: result.paths };
  }, failed);
  const handleWorkPrepare = jsonRoute(async body => {
    const workdir = resolveWorkdir(body.workdir);
    const existing = await fs.promises.stat(workdir).catch(() => null);
    if (existing && !existing.isDirectory()) throw Error(`路径已被文件占用，不是目录：${workdir}`);
    if (!existing)
      await fs.promises.mkdir(workdir, { recursive: true }).catch(error => {
        throw Error(describeFsError(error, workdir));
      });
    // 目录记忆原名账本：旧目录里的 .yan/账本.md 改名为 记忆.md，往后只认这一个名字（见 src/15-tools/21-files.js 的 LEDGER_PATH）。
    // 新名已有就不动。沿用文件写锁；外部程序不拿锁，目标也必须以不覆盖的方式建立。
    const yan = path.join(workdir, ".yan"),
      renamed = path.join(yan, "记忆.md"),
      legacy = path.join(yan, "账本.md");
    const release = await lockFile(renamed);
    try {
      if (!fs.existsSync(renamed) && fs.existsSync(legacy)) {
        try {
          await fs.promises.link(legacy, renamed).catch(error => {
            if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "ENOSYS"].includes(error.code)) throw error;
            return fs.promises.copyFile(legacy, renamed, fs.constants.COPYFILE_EXCL);
          });
          await fs.promises.unlink(legacy);
        } catch {}
      }
    } finally {
      release();
    }
    const entries = await fs.promises.readdir(workdir).catch(() => []);
    return {
      workdir,
      platform: process.platform,
      shell: WORK_SHELL,
      home: workHome(),
      entries: entries.length,
      created: !existing
    };
  }, failed);
  // 用户终端的独立 cd：只改下一条指令的落脚处，不绑对话，也不改变资源树。
  const handleTerminalDir = jsonRoute(async body => {
    const from = resolveWorkdir(body.workdir),
      raw = String(body.path || "").trim();
    if (!raw) throw Error("目录不能为空");
    const expanded = paths.expandHome(raw),
      dir = resolveWorkdir(path.resolve(from, expanded)),
      real = await fs.promises.realpath(dir),
      storage = storeRoot();
    const guarded =
      sandbox.screenStorePath(dir, storage) || sandbox.screenStorePath(real, storage ? await paths.canonicalPath(storage) : "");
    if (guarded) throw Error(guarded);
    if (!(await fs.promises.stat(real)).isDirectory()) throw Error("目标不是目录");
    return { workdir: dir };
  }, failed);
  const handleWorkRun = jsonRoute(async (body, req, res) => {
    const workdir = resolveWorkdir(body.workdir),
      command = String(body.command || "").trim();
    if (!command) throw Error("指令不能为空");
    if (!fs.existsSync(workdir)) throw Error("工作目录已不存在，请重新发送以重建，或另起对话");
    const guarded = sandbox.screenStoreCommand(command, storeRoot(), workdir);
    if (guarded) throw Error(guarded);
    const boxed = body.sandbox === true,
      // 审而后行里规则拦下、审查模型照用户的原话准了的这一条：不再过宽的沙箱与审查规则（存储根那一道、调桥接与藏字仍守）
      reviewed = body.permission === "review" && body.reviewed === true,
      // macOS 上严档沙箱再加一道 seatbelt：静态筛查管不住脚本里现拼的写盘路径（见 server/work/shell.js）
      seatbelt = strictBox(body);
    const unreviewable = reviewed && sandbox.screenUnreviewable(command);
    if (unreviewable) throw Error(`审查拒绝：${unreviewable}`);
    if (boxed && !reviewed) {
      const why = looseTier(body) ? sandbox.screenLoose(command) : sandbox.screenCommand(command, workdir);
      if (why) throw Error(why);
    }
    if (body.permission === "review" && !reviewed) {
      const why = sandbox.screenAutoReview(command, { workdir });
      if (why) throw Error(why);
    }
    if (body.background === true) {
      if (res.destroyed) return;
      console.log(`${stamp()} $ （后台）${command.slice(0, 120)}`);
      const job = startBackground(command, workdir, boxed, seatbelt, body.terminal === true);
      // 编号交付前断开就撤掉这条后台记录与进程——与转入后台那一支用同一个判据。
      onResponseSettled(res, finished => {
        if (!finished) discardBackground(job);
      });
      return body.terminal === true ? backgroundReport(job, 0, res) : backgroundReport(job, 5000);
    }
    console.log(`${stamp()} $ ${command.slice(0, 120)}`);
    // 页面那头停止生成会中止这个请求：响应还没写就断开，即是中止，把指令连同它起的子进程一并杀掉。指令不拿目录锁，见 locks.js
    const signal = requestSignal(res);
    // 模型的 run_command 带 ticket：到时不掐，转入后台接着跑（见 runForeground）。前台最多等十分钟——
    // 指令能跑多久不受它限，只是模型不该被一条指令攥住十分钟以上（单位给错，60000 当毫秒，就是十几个小时）
    if (body.ticket) {
      const waitMs = clampNumber(Number(body.timeout) * 1000, 120000, 1000, 600000),
        { job, report } = await runForeground(command, workdir, boxed, waitMs, signal, String(body.ticket), seatbelt);
      if (!report) return;
      // 转入后台后直到响应写完仍可能断开。编号未交付就撤掉这条后台记录及进程。
      if ("handedOff" in report)
        onResponseSettled(res, finished => {
          if (!finished) discardBackground(job);
        });
      if (res.destroyed) return;
      return report;
    }
    // 探针、测试这类自己跑的：到时即掐。封顶在 2³¹−1 毫秒（约 24 天）只因 setTimeout 超过它会溢出、当作 1 毫秒
    const timeoutMs = clampNumber(Number(body.timeout) * 1000, 120000, 1000, 2147483647);
    // 守的钩子跑测试：将要做的那一步交给它（见 src/19-intent/10-store.js 的 keepHook）
    const hook = body.hook && typeof body.hook === "object" ? body.hook : null,
      env = hook ? { YAN_TOOL: String(hook.tool || ""), YAN_TARGET: String(hook.target || "") } : {};
    const started = Date.now(),
      result = await runShell(command, workdir, timeoutMs, signal, { boxed, env, seatbelt });
    if (result.aborted) console.log(`${stamp()}   已中止：${command.slice(0, 80)}`);
    return { ...result, durationMs: Date.now() - started };
  }, failed);
  // 页面说有话要递（用户补言、主模型递话给帮手）：那条前台指令转入后台，结果当即交回
  const handleWorkRelease = jsonRoute(async body => releaseForeground(body.ticket), failed);
  const handleWorkCheck = jsonRoute(
    async (body, req, res) =>
      checkBackground(body.id, body.stop === true, clampNumber(Number(body.wait) * 1000, 0, 0, 120000), String(body.key || ""), res),
    failed
  );
  // 等一条后台指令结束：请求一直挂着（走总线不占连接），结束了才回；页面停了、关了，请求随之作罢
  const handleWorkWatch = jsonRoute(async (body, req, res) => watchBackground(body.id, body.key, requestSignal(res), res), failed);
  // 发指令前先问一声会不会拦。问而后行（没说档位的也算）问严的沙箱——会拦的照样请示，用户批了这一条就出沙箱跑；
  // 审而后行问宽的沙箱、往外发的几样与审查规则——会拦的交专司里的审查模型再判（见 src/15-tools/03-review.js），
  // 准了即带 reviewed 来跑；审查也不放行的（调桥接、藏字）标 hard，不必去问。kind 只给审查算「同类外发做过没有」
  const handleWorkScreen = jsonRoute(async body => {
    const workdir = resolveWorkdir(body.workdir),
      command = String(body.command || "");
    if (body.permission === "review") {
      // workdir 要传给审查规则：预检与真跑判的必须是同一条规则，否则会「预检放行、执行回绝」，也送不到审查模型
      const system = body.sandbox === true ? sandbox.screenLoose(command) : null,
        egress = sandbox.egressOf(command),
        ruled = sandbox.screenAutoReview(command, { workdir }),
        // 两条规则都命中时都写上：审查看到的是完整的一把尺
        why = [system, egress?.why, ruled].filter(Boolean).join("；");
      const hard = !!sandbox.screenUnreviewable(command) || !!sandbox.screenStoreCommand(command, storeRoot(), workdir);
      return {
        why,
        kind: egress ? egress.kind : "",
        label: egress ? egress.label : "",
        hard,
        // 单纯越界只标疑，不把宽档本来准许的操作变成规则回绝；执行端照常筛查。
        outside: body.sandbox === true && !hard && !system && !ruled ? sandbox.outsideWorkWriteWhy(command, { workdir }) : null
      };
    }
    return { why: sandbox.screenCommand(command, workdir) };
  }, failed);
  // 文件、列与搜、图各一段，共用上面的落点、沙箱筛查与报错写法
  const work = { failed, resolveWorkdir, targetOf, missingHint, shownPath, strictBox, lockFile, storeRoot };

  // 预览另要桥接自己的端口：它起的那个本机来源只许言的页面嵌（frame-ancestors 按这个端口认）
  const preview = createPreview({ ...work, bridgePort });
  return {
    workHome,
    preview,
    SCRATCH_DIR,
    WORK_SHELL,
    shellRunning,
    backgroundRunning,
    // 碰本机磁盘或进程：由 server.js 登记为受信路由
    routes: {
      "POST /api/work/prepare": handleWorkPrepare,
      "POST /api/work/pick": handleWorkPick,
      "POST /api/work/run": handleWorkRun,
      "POST /api/work/terminal-dir": handleTerminalDir,
      "POST /api/work/screen": handleWorkScreen,
      "POST /api/work/release": handleWorkRelease,
      "POST /api/work/check": handleWorkCheck,
      "POST /api/work/watch": handleWorkWatch,
      ...preview.routes,
      ...createFiles(work),
      ...createFind(work),
      ...createIntent(work),
      ...createArchive({ archiveHome, playable, lockFile, scratchBusy, storeRoot })
    }
  };
};
