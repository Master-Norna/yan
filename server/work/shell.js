// 言 · 桥接 · 执事的 shell：起指令（输出转 UTF-8、机密环境变量按沙箱去掉）、整棵收掉进程树、后台指令；桥接退出时一并收掉
"use strict";
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sandbox = require("../sandbox.js");
const { OWN_GROUP, killTree, killTreeSync } = require("../platform.js");
const { tail, decodeClixml, encodePowerShell } = require("./text.js");
const { onResponseSettled } = require("../http.js");

// Windows 上有 PowerShell 7（pwsh）就用它：被 Select-Object -First 截断的原生程序不再报退出码 -1、&& 与 || 可用、
// 原生程序的 stderr 经 2>&1 不再裹成一串 NativeCommandError；没装的退回系统自带的 Windows PowerShell 5.1
const PWSH = process.platform === "win32" && spawnSync("where.exe", ["pwsh"], { windowsHide: true }).status === 0;
const WORK_SHELL = process.platform !== "win32" ? "sh" : PWSH ? "PowerShell 7" : "Windows PowerShell 5.1";
// 包在指令外的一层：先把输入输出切到 UTF-8，再把指令（经环境变量 YAN_COMMAND 递进来）当作一段脚本解析、在当前作用域执行。
// 指令若直接拼进来，写错了（bash 的 heredoc 之类）整段解析不过、切编码那行也没跑，报错按系统代码页吐出来就成了乱码；
// 分开解析，报错是读得懂的字，模型一看就知道改。末尾追记的 $? 是指令最后一句成没成（包成脚本块后外头的 $? 不再是它）。
// 原生程序的退出码在 $LASTEXITCODE；cmdlet 出错不设它，靠那个 $? 兜底，让模型能从退出码看出失败。
// 5.1 下原生程序经 2>&1 写了 stderr（git clone、npm install 的进度）也会让 $? 为假、$LASTEXITCODE 却是 0：最近一条错是
// NativeCommandError 的就不算失败，退出码以 $LASTEXITCODE 为准。
// 5.1 的读写文件 cmdlet 默认按系统代码页、> 写 UTF-16：统一成 UTF-8（写出带 BOM，5.1 读 .ps1 才不当 ANSI），与 write_file 写出的读得通
const POWERSHELL_WRAPPER = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'
if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }
if ($PSVersionTable.PSVersion.Major -lt 6) { foreach ($__c in 'Get-Content','Set-Content','Add-Content','Out-File','Export-Csv','Import-Csv','Select-String') { $PSDefaultParameterValues["$($__c):Encoding"] = 'utf8' } }
try { $__yan = [ScriptBlock]::Create($env:YAN_COMMAND + [Environment]::NewLine + '$__yanOk = $?') }
catch { [Console]::Error.WriteLine("PowerShell 解析不了这条指令：" + $(if ($_.Exception.InnerException) { $_.Exception.InnerException.Message } else { $_.Exception.Message })); exit 1 }
Remove-Item Env:YAN_COMMAND
$__yanOk = $true
. $__yan
if ($LASTEXITCODE) { exit $LASTEXITCODE } elseif (-not $__yanOk -and -not ($Error.Count -and "$($Error[0].FullyQualifiedErrorId)" -like 'NativeCommandError*')) { exit 1 }`;
const WORK_OUTPUT_LIMIT = 20000;
// 交给模型的输出：stderr 里 PowerShell 的 CLIXML 还原成字，终端的颜色控制符（pytest、PowerShell 7 的报错都会带）去掉，过长的留尾
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const shownOutput = (text, stderr = false) =>
  tail((stderr && process.platform === "win32" ? decodeClixml(text) : text).replace(ANSI, ""), WORK_OUTPUT_LIMIT);
// macOS 的严档沙箱：静态筛查管得住写法，管不住脚本里现拼的路径；seatbelt 把写盘收进工作目录（外加临时与各家缓存），读与联网照旧
const MAC_SEATBELT = process.platform === "darwin" && fs.existsSync("/usr/bin/sandbox-exec"),
  SB_STRING = value => JSON.stringify(String(value));
function realpathForSeatbelt(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}
function macSeatbeltProfile(cwd) {
  const home = os.homedir(),
    allowed = new Set([
      realpathForSeatbelt(cwd),
      realpathForSeatbelt(os.tmpdir()),
      "/private/tmp",
      "/tmp",
      "/private/var/tmp",
      "/var/tmp",
      "/private/var/folders",
      "/var/folders",
      "/dev",
      path.join(home, ".npm"),
      path.join(home, ".cache"),
      path.join(home, "Library", "Caches"),
      path.join(home, ".cargo"),
      path.join(home, ".rustup"),
      path.join(home, ".m2"),
      path.join(home, ".gradle"),
      path.join(home, "go")
    ]);
  const filters = [...allowed].map(dir => `(subpath ${SB_STRING(dir)})`).join(" ");
  return `(version 1)\n(allow default)\n(deny file-write* (require-not (require-any ${filters})))\n`;
}
// 桥接退出时把还在跑的指令（前台的与后台的）一并收掉，连根：各份 createShell 都登记到这一处，
// 一套钩子共用（页面一份、测试里另起的几份也算，不每份都往 process 上挂监听）；
// 只替有 child 在跑的那一份占位，跑空就摘掉（见 spawnShell 的 forget），旧实例不会一直留着。
// 登记表与「钩子只挂一套」按 Symbol.for 放进 globalThis：同一进程里载入两份本模块时（实验分支把
// server/work/ 各段按原样再载）也共用一套，下面 listenerCount 的判据才数得对
const HOOKS = (globalThis[Symbol.for("yan.work.shellExitHooks")] ||= { armed: false, shells: new Set() });
const allShells = HOOKS.shells;
function armExitHooks() {
  if (HOOKS.armed) return;
  HOOKS.armed = true;
  const reap = () => {
    for (const shells of allShells) for (const child of shells) killTreeSync(child);
  };
  process.on("exit", reap);
  // POSIX 的信号终止不走 exit 事件：Ctrl+C、被 kill、终端断开也要先收指令再照旧死，
  // 不然 sleep、开发服务器变孤儿挂在后台改文件、占端口。用 on 而非 once：常驻宿主可能收到
  // 多次信号，每发一次都要把此刻在跑的指令收干净（reap 幂等，已结束的由 alive() 挡住）；
  // 只认第一发的话，宿主收完信号继续跑、重起的指令就没人管了。
  // 信号一到先收指令（有意取舍——桥接不知道宿主会不会退，先收更安全；宿主若不退出，指令也不恢复），
  // 宿主自己还听着这个信号就交还它定去留（重发会让常驻监听多吃一次）；
  // 只剩自己一个监听才退场，但走 process.exit：exit 事件上挂的收口（MCP、无头浏览器）才能跟着跑完。
  // 判据的已知盲区：分不清「没有宿主」与「宿主的 once 监听已消费」——once 型宿主先注册时，
  // 它那一发被消费后我们就当无宿主退场，抢在它的异步收尾前。
  if (process.platform !== "win32")
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
      process.on(signal, () => {
        try {
          reap();
        } finally {
          // 减掉自己这一个：还有别的监听就算有人接
          if (process.listenerCount(signal) === 1) process.exit(128 + { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }[signal]);
        }
      });
}
module.exports = function createShell({ toolEnv }) {
  // 起一个 shell 跑指令（Windows 上外面包一层，见 POWERSHELL_WRAPPER）；指令经环境变量递进去，比塞进命令行能长两倍多
  function spawnShell(command, cwd, { boxed = false, env = {}, seatbelt = false } = {}) {
    const win = process.platform === "win32",
      macBox = MAC_SEATBELT && boxed && seatbelt && process.platform === "darwin";
    const args = win
      ? ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encodePowerShell(POWERSHELL_WRAPPER)]
      : macBox
        ? ["-p", macSeatbeltProfile(cwd), "/bin/sh", "-c", command]
        : ["-c", command];
    const inheritedEnv = toolEnv(boxed ? sandbox.sandboxEnv(process.env) : process.env);
    const rawGitConfigCount = Number({ ...inheritedEnv, ...env }.GIT_CONFIG_COUNT ?? 0);
    const gitConfigCount =
      Number.isSafeInteger(rawGitConfigCount) && rawGitConfigCount >= 0 && rawGitConfigCount <= 1024 ? rawGitConfigCount : 0;
    const child = spawn(win ? (PWSH ? "pwsh.exe" : "powershell.exe") : macBox ? "/usr/bin/sandbox-exec" : "/bin/sh", args, {
      cwd,
      windowsHide: true,
      ...OWN_GROUP,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...inheritedEnv,
        TERM: "dumb",
        NO_COLOR: "1",
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
        CI: "1",
        // 窗口是隐藏的、没有输入：git 要在控制台问凭据、问主机指纹、开编辑器写提交说明，只会挂到超时。
        // 让它当场失败、把原因报出来（凭据管理器的登录窗不受影响）；用户自己设了的照旧
        GIT_TERMINAL_PROMPT: "0",
        GIT_EDITOR: process.env.GIT_EDITOR || "true",
        GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || "ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new",
        ...env,
        ...(win ? { YAN_COMMAND: command } : {}),
        // 仓库级 core.fsmonitor 可是可执行命令；仅查 git status 也能执行恶意 hook。
        // Git 的环境配置覆盖仓库本地设置，且不依赖 shell 文本的静态扫描。
        GIT_CONFIG_COUNT: String(gitConfigCount + 1),
        [`GIT_CONFIG_KEY_${gitConfigCount}`]: "core.fsmonitor",
        [`GIT_CONFIG_VALUE_${gitConfigCount}`]: "false"
      }
    });
    // 按字交出输出：一块一块各自解码，汉字恰好跨在两块之间就被劈成两个 �
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    runningShells.add(child);
    allShells.add(runningShells);
    // 外壳退了、它起的孙进程（start /b 起的服务、会常驻的工具）还攥着输出管道：close 要等它们都退才来，指令一直挂着，
    // 超时与停止也收不到（外壳已不在，killTree 无从下手）。外壳退后稍等片刻，管道还没合上就松手，按外壳的退出收尾
    child.once("exit", () => {
      const timer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, 1500);
      child.once("close", () => clearTimeout(timer));
    });
    const forget = () => {
      runningShells.delete(child);
      if (runningShells.size === 0) allShells.delete(runningShells);
    };
    child.on("close", forget);
    child.on("error", forget);
    return child;
  }
  // 正在跑的 shell（前台与后台）：桥接退出时整棵收掉，不留在后台改文件、占端口
  // 登记与摘除都在 spawnShell 里，跟着 child 的生灭走
  const runningShells = new Set();
  armExitHooks();
  function runShell(command, cwd, timeoutMs, signal = null, { boxed = false, env = {}, seatbelt = false } = {}) {
    return new Promise(resolve => {
      const child = spawnShell(command, cwd, { boxed, env, seatbelt });
      let stdout = "",
        stderr = "",
        timedOut = false;
      const cap = (prev, chunk) => (prev + chunk.toString("utf8")).slice(-WORK_OUTPUT_LIMIT * 2);
      child.stdout.on("data", chunk => {
        stdout = cap(stdout, chunk);
      });
      child.stderr.on("data", chunk => {
        stderr = cap(stderr, chunk);
      });
      let aborted = false;
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
      }, timeoutMs);
      // 页面停止生成（请求被中止）：连整棵进程树一起收掉
      const onAbort = () => {
        aborted = true;
        killTree(child);
      };
      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
      child.on("error", error => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve({ exitCode: -1, stdout, stderr: `${stderr}\n无法启动 shell：${error.message}`.trim(), timedOut, aborted });
      });
      child.on("close", (code, signalName) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve({
          exitCode: code ?? (timedOut ? 124 : signalName || aborted ? 1 : 0),
          stdout: shownOutput(stdout),
          stderr: shownOutput(stderr, true),
          timedOut,
          aborted
        });
      });
    });
  }
  // ---- 后台指令：开发服务器、监听构建这类不会自己结束的，放到后台跑，先回头几秒的输出与一个编号，之后用 check_command 取新输出或结束它。
  // 桥接退出时一并收掉。只记最近的若干个，跑完且报过的旧账先清
  const BACKGROUND_KEEP = 24,
    // 没报过的结果另留宽限，供关页后重接（rewatchBackground）；超过宽限也会淘汰，并暂留 evicted 记号。
    BACKGROUND_UNREPORTED_KEEP = 64,
    backgroundJobs = new Map(),
    evictedJobs = new Set();
  let backgroundSeq = 0;
  // 编号在桥接重启后从 bg1 重数：另记一个带这次启动标记的 key，页面刷新后重新等上时按它认，不会等到别的指令上
  const BOOT = Date.now().toString(36);
  // 人的终端复用增量输出，但没有 Agent 的唤醒与长活语义：断开领取 15 秒、或总计 120 秒即收进程树。
  const terminalLeases = new WeakMap();
  function renewTerminalLease(job) {
    const lease = terminalLeases.get(job);
    if (!lease || job.exitCode !== null) return;
    clearTimeout(lease.timer);
    lease.timer = setTimeout(
      () => {
        job.timedOut = true;
        killTree(job.child);
      },
      Math.max(0, Math.min(15000, lease.deadline - Date.now()))
    );
    lease.timer.unref();
  }
  function startBackground(command, workdir, boxed, seatbelt = false, terminal = false) {
    const job = enlist(spawnJob(command, workdir, boxed, seatbelt));
    if (terminal) {
      // 这条是人的终端起的：交付时按到达先后合成一条流（见 backgroundReport），与 lease 在不在无关
      job.terminal = true;
      const lease = { deadline: Date.now() + 120000, timer: null };
      terminalLeases.set(job, lease);
      renewTerminalLease(job);
      job.ended.then(() => {
        clearTimeout(lease.timer);
        terminalLeases.delete(job);
      });
    }
    return job;
  }
  // 起进程、接住两路输出，先不编号：前台指令也这样起，跑完了就不占编号与名额，转入后台时才登记（enlist）
  function spawnJob(command, workdir, boxed, seatbelt = false) {
    const child = spawnShell(command, workdir, { boxed, seatbelt }),
      job = {
        id: "",
        key: "",
        command,
        child,
        exitCode: null,
        timedOut: false,
        started: Date.now(),
        grew: Date.now(),
        // 两路输出各留最近一截；all 是按到达先后合成的同一条，终端的输出要照着它显示，
        // 不能把 stdout、stderr 各自归堆再拼。base 是已裁掉的字数、read 是已交出去的位置（都按从头算的绝对位置记，裁了也对得上）
        text: { out: "", err: "", all: "" },
        base: { out: 0, err: 0, all: 0 },
        read: { out: 0, err: 0, all: 0 }
      };
    const take = (key, chunk) => {
      const text = chunk.toString("utf8");
      for (const slot of [key, "all"]) {
        job.text[slot] += text;
        job.grew = Date.now();
        const cut = job.text[slot].length - WORK_OUTPUT_LIMIT * 4;
        if (cut > 0) {
          job.text[slot] = job.text[slot].slice(cut);
          job.base[slot] += cut;
        }
      }
    };
    child.stdout.on("data", chunk => take("out", chunk));
    child.stderr.on("data", chunk => take("err", chunk));
    child.on("error", error => {
      take("err", `无法启动 shell：${error.message}`);
      job.exitCode = -1;
    });
    child.on("close", code => {
      job.exitCode = code ?? 1;
    });
    // 结束了（或压根没起来）：等着它的页面据此叫醒模型（见 watchBackground）
    job.ended = new Promise(resolve => {
      child.once("close", resolve);
      child.once("error", resolve);
    });
    return job;
  }
  function enlist(job) {
    job.id = `bg${++backgroundSeq}`;
    job.key = `${BOOT}-${backgroundSeq}`;
    for (const [id, old] of backgroundJobs)
      if (backgroundJobs.size >= BACKGROUND_KEEP && old.exitCode !== null && old.reported) backgroundJobs.delete(id);
    // 登记新任务时清理旧表：没报过且已结束的若超限，按登记先后丢最早登记的几条，不按结束时刻排。
    // 近期淘汰编号另记，watch/check 问到时能说明结果没留住。
    const ended = [...backgroundJobs].filter(([, old]) => old.exitCode !== null && !old.reported);
    for (const [id] of ended.slice(0, Math.max(0, ended.length - BACKGROUND_UNREPORTED_KEEP))) {
      backgroundJobs.delete(id);
      evictedJobs.add(id);
      while (evictedJobs.size > 1024) evictedJobs.delete(evictedJobs.values().next().value);
    }
    backgroundJobs.set(job.id, job);
    return job;
  }
  // ---- 前台指令（run_command 不带 background）：起法同后台指令，等它结束再回话。等满 waitMs 还没完、或页面说有话要递
  // （用户补言、主模型递话给帮手，见 releaseForeground），就编号转入后台接着跑，不掐——模型当即拿回结果去做别的、读插话，
  // 结束时照后台指令的路子叫醒它。页面停止生成（signal）才连整棵进程树收掉
  const releases = new Map();
  async function runForeground(command, workdir, boxed, waitMs, signal, ticket, seatbelt = false) {
    const job = spawnJob(command, workdir, boxed, seatbelt);
    let timer, onAbort;
    const why = await Promise.race([
      job.ended.then(() => "ended"),
      new Promise(resolve => {
        timer = setTimeout(resolve, waitMs, "waited");
        releases.set(ticket, () => resolve("released"));
        onAbort = () => resolve("aborted");
        if (signal?.aborted) onAbort();
        else signal?.addEventListener("abort", onAbort, { once: true });
      })
    ]);
    clearTimeout(timer);
    releases.delete(ticket);
    signal?.removeEventListener("abort", onAbort);
    if (why === "aborted") {
      killTree(job.child);
      return { job, report: null };
    }
    // 在等待内结束的不编号，也就没有下一回可取：交最后的一截，与不带 ticket 的老路一致（报错与结论多在末尾）。
    // 转入后台的仍按游标一批批交，下一回从实际交到的位置接着取。
    if (why === "ended") return { job, report: finalReport(job) };
    enlist(job);
    return { job, report: { ...(await backgroundReport(job, 0)), handedOff: why } };
  }
  // 前台指令结束时的这份回报：没有编号，不说「可再取」；缓冲里被裁掉的前面那截照实报省略。
  // 切在行首，读起来是整行；一行就超了才硬切。
  function finalReport(job) {
    const piece = (key, stderr = false) => {
      let text = (stderr && process.platform === "win32" ? decodeClixml(job.text[key]) : job.text[key]).replace(ANSI, ""),
        skipped = job.base[key];
      if (text.length > WORK_OUTPUT_LIMIT) {
        const cut = text.length - WORK_OUTPUT_LIMIT,
          line = text.indexOf("\n", cut),
          at = line >= 0 && line - cut <= WORK_OUTPUT_LIMIT / 2 ? line + 1 : cut;
        skipped += at;
        text = text.slice(at);
      }
      return (skipped ? `…（前面 ${skipped} 字已省略）\n` : "") + text;
    };
    return {
      id: job.id,
      key: job.key,
      running: job.exitCode === null,
      exitCode: job.exitCode,
      stdout: piece("out"),
      stderr: piece("err", true),
      durationMs: Date.now() - job.started,
      ...(job.timedOut ? { timedOut: true } : {})
    };
  }
  function releaseForeground(ticket) {
    const release = releases.get(String(ticket || ""));
    release?.();
    return { released: !!release };
  }
  // 等到指令结束、输出停了一会儿（服务器起好了往往就不再出声）或时间到；交出去的是上次取过之后的新输出
  async function backgroundReport(job, waitMs, res, watchSeq = 0) {
    const start = Date.now(),
      until = start + waitMs;
    while (!res?.destroyed && Date.now() < until && job.exitCode === null && Date.now() - Math.max(job.grew, start) < 1500)
      await new Promise(resolve => setTimeout(resolve, 200));
    if (res && job.reporting && !res.destroyed) {
      let close;
      const closed = new Promise(resolve => (close = resolve));
      res.once("close", close);
      try {
        while (job.reporting && !res.destroyed) await Promise.race([job.reporting, closed]);
      } finally {
        res.removeListener("close", close);
      }
    }
    if (res?.destroyed) return;
    // 一次交一段：从上次交到的位置起，至多 WORK_OUTPUT_LIMIT 字；交付到哪儿才把游标推到哪儿，下一回接着取，
    // 不把没交出去的那截悄悄跳过去。缓冲把还没交的那截挤掉了才报省略，并说清多少字没留住。
    const piece = (key, stderr = false) => {
      const start = Math.max(job.read[key], job.base[key]),
        skipped = job.read[key] < job.base[key] ? job.base[key] - job.read[key] : 0,
        full = job.text[key].slice(start - job.base[key]);
      let text = full;
      if (text.length > WORK_OUTPUT_LIMIT) {
        // 切在行尾，读起来是整行；一行就超了才硬切
        const cut = text.lastIndexOf("\n", WORK_OUTPUT_LIMIT);
        text = text.slice(0, cut >= WORK_OUTPUT_LIMIT / 2 ? cut + 1 : WORK_OUTPUT_LIMIT);
      }
      const shown = (stderr && process.platform === "win32" ? decodeClixml(text) : text).replace(ANSI, "");
      return {
        text: (skipped ? `…（前面 ${skipped} 字已省略）\n` : "") + shown,
        next: start + text.length,
        more: text.length < full.length
      };
    };
    // 人的终端按桥接收到的先后显示两路输出：all 就是这条合并流，stderr 不再另交一份。
    const terminal = job.terminal === true,
      out = piece(terminal ? "all" : "out"),
      err = terminal ? null : piece("err", true);
    const report = {
      id: job.id,
      key: job.key,
      running: job.exitCode === null,
      exitCode: job.exitCode,
      stdout: out.text + (out.more && !terminal ? "\n…（还有后续输出，可再取）" : ""),
      stderr: err ? err.text + (err.more ? "\n…（还有后续输出，可再取）" : "") : "",
      // 这一轮没交完：终端据此接着领取，别把「进程已退出」当成「输出已交齐」
      ...(out.more || err?.more ? { more: true } : {}),
      durationMs: Date.now() - job.started,
      ...(job.timedOut ? { timedOut: true } : {}),
      ...(job.stopped ? { stopped: true } : {})
    };
    const end = {
      out: terminal ? job.read.out : out.next,
      err: terminal ? job.read.err : err.next,
      all: terminal ? out.next : job.read.all
    };
    if (!res) job.read = end;
    else {
      // 查看与监听共用一份输出：一次只交一份，写完才推进到这份快照的末尾；断线就让下一请求照旧领取。
      let release;
      job.reporting = new Promise(resolve => (release = resolve));
      onResponseSettled(res, finished => {
        if (finished) {
          job.read = end;
          // 监听回报记下获选的序号，分清让位的旧监听与写回报时刚接入的新监听。
          if (!report.running) job.reported ||= watchSeq || true;
        }
        job.reporting = null;
        release();
      });
    }
    return report;
  }
  // 尚未把编号交给页面便断开：无人能再凭编号叫停它，立即撤去并收掉进程。
  function discardBackground(job) {
    backgroundJobs.delete(job.id);
    job.reported = true;
    killTree(job.child);
  }
  // 桥接退出（正常退与信号终止）时的收口在模块那层，见上面的 armExitHooks
  // check_command：取后台指令的新输出；stop 时先收掉它（最多等三秒）
  // key：页面收口时带上（编号在桥接重启后重数，不带 key 可能收到别的指令上）
  async function checkBackground(id, stop, waitMs, key, res) {
    const job = backgroundJobs.get(String(id || ""));
    if (!job || (key && job.key !== key))
      throw Error(
        evictedJobs.has(String(id))
          ? `编号为 ${id} 的后台指令结束得久，后起的指令又多，结果没能留住`
          : `没有编号为 ${id} 的后台指令（桥接重启过，或已被后起的指令挤出记录的话，之前的后台指令已随之结束）`
      );
    // 终端的领取必须带自己的 key，不能借编号续租另一条指令。
    if (terminalLeases.has(job)) {
      if (key !== job.key) throw Error("终端指令编号已失效");
      if (!stop) renewTerminalLease(job);
    }
    if (stop && job.exitCode === null) {
      // 模型亲手结束的：三秒里进程没退出时也记下，稍后真退出了照「已停止」收口、不再叫醒它
      job.stopped = true;
      killTree(job.child);
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 3000);
        job.child.once("close", () => {
          clearTimeout(timer);
          resolve(null);
        });
      });
    }
    return backgroundReport(job, waitMs, res);
  }
  // 等后台指令结束再回话：页面据此叫醒模型，不必轮询。后挂的监听优先，先前的等到回报写完才作罢；
  // 若优先的监听断开，由还在等的接替。模型自己用 check_command 看到它结束也算报过（页面只改签，不叫醒）。
  async function watchBackground(id, key, signal, res) {
    const job = backgroundJobs.get(String(id || ""));
    if (!job || (key && job.key !== key)) return { id, lost: true, ...(evictedJobs.has(String(id)) ? { evicted: true } : {}) };
    const reported = () => ({ id, reported: true, exitCode: job.exitCode });
    if (job.reported) return reported();
    const watches = (job.watches ??= new Set()),
      seq = (job.watchSeq = (job.watchSeq || 0) + 1);
    let leave;
    const gone = new Promise(resolve => (leave = resolve));
    const stop = () => {
      watches.delete(gone);
      leave();
    };
    watches.add(gone);
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
    try {
      await Promise.race([job.ended, gone]);
      while (!signal?.aborted && !res.destroyed) {
        if (job.reported) return typeof job.reported === "number" && job.reported > seq ? { id, superseded: true } : reported();
        // 先等正在写的响应结清；否则等最后挂上的监听领取或离开。
        const pending = job.reporting || [...watches].at(-1);
        if (pending === gone)
          return { ...(await backgroundReport(job, 0, res, seq)), command: job.command, ...(job.stopped ? { stopped: true } : {}) };
        await Promise.race([pending, gone]);
      }
      return { id, superseded: true };
    } finally {
      stop();
      signal?.removeEventListener("abort", stop);
    }
  }
  return {
    WORK_SHELL,
    runShell,
    runForeground,
    releaseForeground,
    startBackground,
    backgroundReport,
    discardBackground,
    checkBackground,
    watchBackground,
    // 还有后台指令在跑：言.exe 起的桥接据此不随页面退出（见 server.js 的 --exit-with-page）
    shellRunning: () => runningShells.size > 0,
    backgroundRunning: () => [...backgroundJobs.values()].some(job => job.exitCode === null)
  };
};
