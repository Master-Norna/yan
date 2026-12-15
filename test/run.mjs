// 端到端测试运行器（无 npm 依赖）：浏览器用例共用假模型、测试桥接和无头浏览器，游目另起模型浏览器；桥接安全用例用独立桥接。
// 按 PASS / FAIL 行统计，非零退出或被信号终止但没写 FAIL 的子进程也算一败。
// 用法：node test/run.mjs [文件名片段…]      例：node test/run.mjs memory side-notes
import { spawn, spawnSync } from "node:child_process";
import { connect, STAGE_DEBUG_PORT, PAGE } from "./lib.mjs";
import { probeTestPort } from "./helpers/test-ports.mjs";
import { inspectSpecResult } from "./helpers/spec-result.mjs";
import { selectSpecFiles, shardSpecFiles } from "./helpers/spec-select.mjs";
import { checkSyntax } from "./helpers/syntax-check.mjs";
import { existsSync, mkdirSync, rmSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url)),
  ROOT = path.join(HERE, ".."),
  TMP = path.join(HERE, ".tmp");
const BRIDGE_PORT = 8799,
  SECURITY_PORT = 8797,
  DEBUG_PORT = 9333;
const only = process.argv.slice(2);
// CI 的各分片在独立 runner 上执行；本地默认整套，仍可按文件名筛选。
const shard = /^(\d+)\/(\d+)$/.exec(process.env.YAN_TEST_SHARD || "1/1"),
  shardIndex = Number(shard?.[1]),
  shardCount = Number(shard?.[2]);
if (!Number.isSafeInteger(shardIndex) || !Number.isSafeInteger(shardCount) || shardIndex < 1 || shardIndex > shardCount) {
  console.error("YAN_TEST_SHARD 应为 1/2 这样的分片编号/总数");
  process.exit(2);
}
const inShard = index => index % shardCount === shardIndex - 1;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browsers =
  process.platform === "win32"
    ? [
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
      ]
    : process.platform === "darwin"
      ? ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
      : ["/usr/bin/microsoft-edge", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
const browser = process.env.YAN_TEST_BROWSER || browsers.find(existsSync);
if (!browser) {
  console.error("找不到 Edge / Chrome，可用 YAN_TEST_BROWSER 指定可执行文件路径");
  process.exit(2);
}

// 语法先过一遍，含浏览器收到的实际拼接产物
try {
  const count = checkSyntax(ROOT);
  console.log(`语法检查通过：${count} 个文件和 support.js`);
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

// 上一次的浏览器可能还没完全退出（crashpad 会多活一会儿），清理失败不算错，换个新的配置目录即可
const tryRm = target => {
  try {
    rmSync(target, { recursive: true, force: true, maxRetries: 2 });
  } catch {}
};
const children = [];
const start = (cmd, args, extra = {}) => {
  const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], ...extra });
  children.push(child);
  return child;
};
// 测试浏览器与 stage 的模型浏览器共用同一套参数；各自独立 profile，互不干扰
const browserArgs = (port, profile, extra = []) => [
  "--headless=new",
  "--disable-gpu",
  "--disable-gpu-sandbox",
  "--disable-software-rasterizer",
  "--no-sandbox",
  "--no-first-run",
  "--lang=zh-CN",
  "--no-default-browser-check",
  // Edge 起来后会为兼容层自己重启一回：重启出的进程不再是这里的子进程，收尾的 taskkill /T 够不着，占着调试口留到下一回（playwright 也带这一项）
  "--edge-skip-compat-layer-relaunch",
  `--remote-debugging-port=${port}`,
  // 看台（test/stage.mjs）从言的页面直连这个调试口，得放行言的来源
  `--remote-allow-origins=http://127.0.0.1:${BRIDGE_PORT}`,
  `--user-data-dir=${profile}`,
  ...extra,
  "about:blank"
];
const waitPort = async (port, timeout = 8000) => {
  const t = Date.now();
  while (Date.now() - t < timeout) {
    try {
      await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) });
      return;
    } catch {
      await sleep(150);
    }
  }
  throw Error(`端口 ${port} 未就绪`);
};
const startBrowser = async (port, profile, extra = []) => {
  const p = start(browser, browserArgs(port, profile, extra));
  let errors = "";
  p.stderr.on("data", data => (errors = (errors + data.toString()).slice(-1200)));
  try {
    await waitPort(port, 15_000);
    return p;
  } catch (error) {
    throw Error(`浏览器调试口未就绪（端口 ${port}，退出码 ${p.exitCode ?? "尚未退出"}）：${errors || error.message}`);
  }
};
const stopAll = () => {
  for (const child of children) {
    try {
      if (process.platform === "win32") {
        const result = spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" });
        if (result.status !== 0) child.kill();
      } else child.kill("SIGKILL");
    } catch {}
  }
};
process.on("exit", stopAll);
process.on("SIGINT", () => {
  stopAll();
  process.exit(130);
});

let failed = 0,
  passed = 0;
const runSpec = (file, env = {}) =>
  new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(HERE, file)], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let out = "",
      err = "";
    child.stdout.on("data", d => {
      out += d;
    });
    child.stderr.on("data", d => {
      err += d;
    });
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
    }, 180000);
    child.on("close", (exit, signal) => {
      clearTimeout(timer);
      // 超时被杀的退出码是 null、只有 signal：照样算没跑完
      const { code, lines, p, f, failures, missing } = inspectSpecResult(file, out, exit, signal);
      passed += p;
      failed += failures;
      if (missing) console.log(`   FAIL ${file} 未报告任何 PASS / FAIL；不把空测试当作成功`);
      console.log(`\n== ${file}: ${p} 过 / ${f} 败${code ? `（退出码 ${code}）` : ""}`);
      for (const l of lines) if (l.startsWith("FAIL") || l.startsWith("  [")) console.log("   " + l.slice(0, 400));
      if (code && err.trim()) console.log("   " + err.trim().split(/\r?\n/).slice(0, 12).join("\n   "));
      resolve();
    });
  });

// 端口若已被别的进程占着，用例可能悄悄连到旧进程。先试绑定，不用 HTTP 响应猜占用。
for (const port of [BRIDGE_PORT, SECURITY_PORT, 8798, DEBUG_PORT, STAGE_DEBUG_PORT]) {
  try {
    await probeTestPort(port);
  } catch (error) {
    if (error.code === "EADDRINUSE") {
      console.error(`端口 ${port} 已被占用，请先关掉占着它的进程（上次的假模型 / 桥接 / 浏览器）再跑测试`);
    } else {
      console.error(`端口 ${port} 无法监听：${error.message}`);
    }
    process.exit(2);
  }
}
// 用例选择与校验放在清 .tmp 之前：名字打错或点到骨架、假服务，不该顺手清掉上一轮的浏览器资料与诊断文件。
const files = readdirSync(HERE).filter(f => f.endsWith(".mjs")),
  { matched, runnable, unknown, manual } = selectSpecFiles(files, only);
if (unknown.length) {
  console.error(`没有文件名包含「${unknown.join(" ")}」；单测请用 npm run unit`);
  process.exit(2);
}
if (only.length && manual.length) console.error("sandbox-replay 要拿真实对话另行手跑：node test/sandbox-replay.mjs --diff");
const bridgeSecurity = matched.includes("bridge-security.mjs") && inShard(0);
// 显式给了名字，却一个能跑的用例都没选中（骨架、假服务、手跑脚本）：不能静默落成「0 过 0 败、退出码 0」
if (only.length && !runnable.length && !bridgeSecurity) {
  console.error(`给定的名字没有可运行的用例：${only.join(" ")}`);
  process.exit(2);
}
// prompt-size 随套件运行，但只报数字，不按差值判 PASS / FAIL。
const specs = shardSpecFiles(runnable, shardIndex, shardCount);
// 分片在筛选之后做：名字都挑中了，也要看这一片里还剩没剩下用例——筛成空同样是「0 过 0 败、退出码 0」
if (only.length && !specs.length && !bridgeSecurity) {
  console.error(`「${only.join(" ")}」不在分片 ${shardIndex}/${shardCount} 里：这一片没有可跑的用例（去掉 YAN_TEST_SHARD 或换一片）`);
  process.exit(2);
}
// 点名的一批里有一部分落在别的分片：照样跑，但写一句，免得以为点到的都跑了
if (only.length && specs.length < runnable.length) {
  console.error(`分片 ${shardIndex}/${shardCount} 跳过：${runnable.filter(file => !specs.includes(file)).join(" ")}`);
}
// 端口占用时须原样退出，别清掉正在跑的那一轮的浏览器资料与诊断文件。
tryRm(TMP);
mkdirSync(TMP, { recursive: true });
try {
  // 桥接安全检查：单独一个桥接实例，不需要浏览器
  if (bridgeSecurity) {
    // 这一路的存储根在 TMP/security，不在下面统一清的 TMP/.yan 里：上一回留的配置会让 savedAt 接着往上加，断言对不上
    rmSync(path.join(TMP, "security"), { recursive: true, force: true });
    start(process.execPath, ["server.js"], {
      cwd: ROOT,
      // YAN_TEST_SECRET_TOKEN：名字像机密的环境变量，沙箱里的指令不该看见它（bridge-security 里查）
      env: {
        ...process.env,
        YAN_PORT: String(SECURITY_PORT),
        YAN_HOME: path.join(TMP, "security", ".yan"),
        YAN_TEST_SECRET_TOKEN: "leak-me"
      }
    });
    await waitPort(SECURITY_PORT);
    await runSpec("bridge-security.mjs", { YAN_PORT: String(SECURITY_PORT) });
  }
  // 看台用例的模型浏览器：单独一个实例，模型页与 fresh 才会落在同一个窗口里。
  // 言的页面留在主测试浏览器中，不进入模型的标签列表，也不会因模型换页被切到后台。
  if (specs.includes("stage.mjs")) {
    const profile = path.join(TMP, `browser-profile-stage-${Date.now().toString(36)}`);
    // 本机装的扩展（如 ChatGPT）会自己开一页，看台照合约跟过去，测试的标签断言便对不上：模型浏览器不带扩展
    await startBrowser(STAGE_DEBUG_PORT, profile, ["--disable-extensions"]);
  }
  if (specs.length) {
    // 存储根指到临时目录，别把测试的对话、卷宗与配置写进用户的 ~/.yan
    start(process.execPath, ["server.js"], {
      cwd: ROOT,
      env: {
        ...process.env,
        YAN_PORT: String(BRIDGE_PORT),
        YAN_HOME: path.join(TMP, ".yan"),
        // ChatGPT 订阅的授权端与接口指到假服务（见 fake-llm.mjs）
        YAN_CHATGPT_AUTH: "http://127.0.0.1:8798/chatgpt-auth",
        // 游目「用系统浏览器打开」：测试里不真去开系统浏览器
        YAN_NO_EXTERNAL: "1",
        // 随言带来的技能不拷进测试的技能目录：用例各自摆自己的
        YAN_BUILTIN_SKILLS: "",
        YAN_CHATGPT_API: "http://127.0.0.1:8798/chatgpt/v1"
      }
    });
    start(process.execPath, [path.join(HERE, "fake-llm.mjs")], { cwd: ROOT });
    await waitPort(BRIDGE_PORT);
    await waitPort(8798);
    const profile = path.join(TMP, `browser-profile-${Date.now().toString(36)}`);
    await startBrowser(DEBUG_PORT, profile);
    for (const spec of specs) {
      // 上一个用例的页面还开着，会接着往对话目录写（巡检、卸载时的补写）：先把它领到空白页，再清目录
      try {
        const { send, close } = await connect();
        await send("Page.navigate", { url: "about:blank" });
        // 离页时补写的配置（防抖一秒、再加一次往返）要在清目录前落完：否则它落进下一个用例的空根，
        // 下一个用例灌的浏览器记录又不再压过磁盘，就会带着上一个用例的模型开跑
        await sleep(1500);
        // 浏览器这一侧的记录（localStorage、IndexedDB）也清掉：不然上一个用例的对话会被下一个页面读回来、写回磁盘，
        // 用例单跑能过、连着跑却多出一段
        await send("Storage.clearDataForOrigin", { origin: new URL(PAGE).origin, storageTypes: "all" });
        close();
      } catch {}
      tryRm(path.join(TMP, "work"));
      // 存储根整个清掉（对话、卷宗、配置）：上一个用例落盘的不能混进下一个。旧页面离开时补写的那一笔可能正落在桥接手里，
      // 删的时候文件还占着或刚写出来；有限次重试，最后再补删一次。
      for (let i = 0; i < 20 && existsSync(path.join(TMP, ".yan")); i++) {
        tryRm(path.join(TMP, ".yan"));
        if (existsSync(path.join(TMP, ".yan"))) await sleep(150);
      }
      await sleep(400);
      tryRm(path.join(TMP, ".yan"));
      await runSpec(spec);
    }
  }
} finally {
  stopAll();
  await sleep(300);
  tryRm(path.join(TMP, "work"));
}
console.log(`\n共 ${passed} 过 / ${failed} 败（分片 ${shardIndex}/${shardCount}）`);
process.exit(failed ? 1 : 0);
