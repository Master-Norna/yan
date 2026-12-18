import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import dns from "node:dns";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import zlib from "node:zlib";

const {
  selectRelease,
  releaseName,
  programDirOf,
  sweepInstallers,
  sweepOldPrograms,
  sweepPartialPackages,
  sweepOldPackages,
  downloadTo,
  routes
} = createRequire(import.meta.url)("../../server/update.js");
const { extractZip, swap, restore, retireBackup, stopLaunched, gone, waitStarted, portFree, waitPortFree } = createRequire(import.meta.url)(
  "../../server/update-runner.js"
);
const name = "yan-1.10.0-win-x64.zip";
const url = "https://github.com/yan-systems/yan/releases/download/v1.10.0/" + name;
const release = {
  tag_name: "v1.10.0",
  draft: false,
  prerelease: false,
  assets: [{ name, state: "uploaded", browser_download_url: url }]
};

test("更新只比较正式发布版本，按数字而非字符串排序", () => {
  assert.deepEqual(selectRelease("1.9.9", release, "win32", "x64"), { status: "available", version: "1.10.0", name, url });
  assert.equal(selectRelease("1.10.0", release, "win32", "x64").status, "current");
  assert.equal(selectRelease("2.0.0", release, "win32", "x64").status, "current");
  assert.throws(() => selectRelease("1.9.9", { ...release, draft: true }, "win32", "x64"));
  assert.throws(() => selectRelease("1.9.9", { ...release, prerelease: true }, "win32", "x64"));
  assert.throws(() => selectRelease("1.9.9", { ...release, tag_name: "main" }, "win32", "x64"));
});

test("更新只取当前平台正式 ZIP，不取源码、其他平台或任意地址", () => {
  assert.equal(selectRelease("1.9.9", release, "darwin", "arm64").status, "unavailable");
  assert.equal(selectRelease("1.9.9", release, "linux", "x64").status, "unavailable");
  assert.equal(selectRelease("1.9.9", { ...release, assets: [] }, "win32", "x64").status, "unavailable");
  assert.equal(
    selectRelease(
      "1.9.9",
      { ...release, assets: [{ name, state: "uploaded", browser_download_url: "https://example.com/a.zip" }] },
      "win32",
      "x64"
    ).status,
    "unavailable"
  );
  const macName = "yan-1.10.0-mac-arm64.zip",
    macUrl = "https://github.com/yan-systems/yan/releases/download/v1.10.0/" + macName;
  assert.equal(
    selectRelease("1.9.9", { ...release, assets: [{ name: macName, state: "uploaded", browser_download_url: macUrl }] }, "darwin", "arm64")
      .url,
    macUrl
  );
});

test("包名与下载地址只照版本与平台拼，不认别的写法", () => {
  assert.deepEqual(releaseName("1.4.13", "win32", "x64"), {
    version: "1.4.13",
    target: "win-x64",
    name: "yan-1.4.13-win-x64.zip",
    url: "https://github.com/yan-systems/yan/releases/download/v1.4.13/yan-1.4.13-win-x64.zip"
  });
  assert.throws(() => releaseName("1.4", "win32", "x64"));
  assert.throws(() => releaseName("1.4.13", "linux", "x64"));
  assert.throws(() => releaseName("../1.4.13", "win32", "x64"));
});

test("自动安装认便携包的布局，不认外层目录名；源码或系统 Node 不替换", () => {
  const layout = dir => {
    const files = new Set([path.join(dir, "言.exe"), path.join(dir, "server.js"), path.join(dir, "node", "node.exe")]);
    return p => files.has(p);
  };
  // 解压后把「言」改了名，布局仍在，照样能更新
  for (const dir of [path.resolve("apps/言"), path.resolve("apps/Yan-portable")]) {
    const win = path.join(dir, "node", "node.exe");
    assert.equal(programDirOf(win, "win32", layout(dir)), dir);
  }
  // 少了启动器或入口，就不是可自动替换的便携包
  assert.equal(
    programDirOf(path.join(path.resolve("apps/言"), "node", "node.exe"), "win32", p =>
      ["言.exe", path.join("node", "node.exe")].some(name => p.endsWith(name))
    ),
    ""
  );
  assert.equal(
    programDirOf(path.join(path.resolve("apps/言"), "node", "node.exe"), "win32", () => false),
    ""
  );
  assert.equal(
    programDirOf(path.resolve("Program Files/nodejs/node.exe"), "win32", () => true),
    ""
  );

  const mac = path.resolve("apps/言 改过名");
  const macLayout = p => [path.join(mac, "start.command"), path.join(mac, "server.js")].includes(p);
  assert.equal(programDirOf(path.join(mac, "node", "bin", "node"), "darwin", macLayout), mac);
  assert.equal(
    programDirOf(path.join(mac, "node", "bin", "node"), "darwin", () => false),
    ""
  );
  assert.equal(
    programDirOf(path.resolve("usr/local/bin/node"), "darwin", () => true),
    ""
  );
});

function makeZip(files) {
  const chunks = [],
    central = [];
  let offset = 0;
  for (const [entry, content] of Object.entries(files)) {
    const data = Buffer.from(content),
      name = Buffer.from(entry, "utf8"),
      crc = zlib.crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const entryHeader = Buffer.alloc(46);
    entryHeader.writeUInt32LE(0x02014b50, 0);
    entryHeader.writeUInt16LE(20, 4);
    entryHeader.writeUInt16LE(20, 6);
    entryHeader.writeUInt16LE(0x0800, 8);
    entryHeader.writeUInt32LE(crc, 16);
    entryHeader.writeUInt32LE(data.length, 20);
    entryHeader.writeUInt32LE(data.length, 24);
    entryHeader.writeUInt16LE(name.length, 28);
    entryHeader.writeUInt32LE(offset, 42);
    central.push(entryHeader, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(central),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, directory, end]);
}

test("ZIP 解开后子目录、中文名与内容都对得上", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-zip-"));
  try {
    const zip = path.join(dir, "包.zip");
    fs.writeFileSync(zip, makeZip({ "言/package.json": '{"version":"1.4.13"}', "言/子目录/文.txt": "你好" }));
    assert.equal(extractZip(zip, path.join(dir, "out")), 2);
    assert.equal(fs.readFileSync(path.join(dir, "out", "言", "package.json"), "utf8"), '{"version":"1.4.13"}');
    assert.equal(fs.readFileSync(path.join(dir, "out", "言", "子目录", "文.txt"), "utf8"), "你好");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ZIP 里的路径指到目标目录之外时整包不认", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-zip-"));
  try {
    const zip = path.join(dir, "坏.zip");
    fs.writeFileSync(zip, makeZip({ "../越界.txt": "不" }));
    assert.throws(() => extractZip(zip, path.join(dir, "out")), /指向目录外/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 换旧目录前的失败：让不开就保留旧版，不做逐文件覆盖（覆盖到一半会留下新旧混装，也没有完整的旧目录可回）
test("旧目录让不开时整包不换、原样保留", async () => {
  const parent = fs.realpathSync(os.tmpdir()),
    dir = fs.mkdtempSync(path.join(parent, "yan-swap-busy-")),
    program = path.join(dir, "言"),
    staging = path.join(dir, "新包", "言");
  try {
    fs.mkdirSync(program, { recursive: true });
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(program, "package.json"), '{"version":"1.0.0"}');
    fs.writeFileSync(path.join(program, "旧版.txt"), "旧");
    fs.writeFileSync(path.join(staging, "package.json"), '{"version":"2.0.0"}');
    fs.writeFileSync(path.join(staging, "新版.txt"), "新");
    const original = fs.renameSync;
    fs.renameSync = () => {
      const error = new Error("目录被占用");
      error.code = "EBUSY";
      throw error;
    };
    try {
      await assert.rejects(
        swap(program, staging, () => {}, { attempts: 2, delay: 1 }),
        /被占用/
      );
    } finally {
      fs.renameSync = original;
    }
    assert.equal(fs.readFileSync(path.join(program, "package.json"), "utf8"), '{"version":"1.0.0"}');
    assert.equal(fs.readFileSync(path.join(program, "旧版.txt"), "utf8"), "旧");
    assert.equal(fs.existsSync(path.join(program, "新版.txt")), false);
    assert.equal(fs.readFileSync(path.join(staging, "新版.txt"), "utf8"), "新");
    assert.equal(fs.readdirSync(dir).filter(name => name.includes(".old-")).length, 0);
  } finally {
    if (path.dirname(fs.realpathSync(dir)) !== parent || !path.basename(dir).startsWith("yan-swap-busy-")) throw Error("测试清理越界");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("换上新版之后失败能整目录回滚，旧目录里的文件原样回来", async () => {
  const parent = fs.realpathSync(os.tmpdir()),
    dir = fs.mkdtempSync(path.join(parent, "yan-swap-restore-")),
    program = path.join(dir, "言"),
    staging = path.join(dir, "新包", "言");
  try {
    fs.mkdirSync(program, { recursive: true });
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(program, "package.json"), '{"version":"1.0.0"}');
    fs.writeFileSync(path.join(program, "旧版.txt"), "旧");
    fs.writeFileSync(path.join(staging, "package.json"), '{"version":"2.0.0"}');
    fs.writeFileSync(path.join(staging, "新版.txt"), "新");
    const { backup } = await swap(program, staging, () => {}, { attempts: 1 });
    assert.equal(fs.readFileSync(path.join(program, "package.json"), "utf8"), '{"version":"2.0.0"}');
    assert.equal(fs.readFileSync(path.join(backup, "package.json"), "utf8"), '{"version":"1.0.0"}');
    const log = [];
    assert.equal(await restore(program, backup, message => log.push(message)), true);
    assert.equal(fs.readFileSync(path.join(program, "package.json"), "utf8"), '{"version":"1.0.0"}');
    assert.equal(fs.readFileSync(path.join(program, "旧版.txt"), "utf8"), "旧");
    assert.equal(fs.existsSync(path.join(program, "新版.txt")), false);
    assert.equal(fs.existsSync(backup), false);
    assert.match(log.join("\n"), /恢复成功/);
  } finally {
    if (path.dirname(fs.realpathSync(dir)) !== parent || !path.basename(dir).startsWith("yan-swap-restore-")) throw Error("测试清理越界");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("旧目录已让开、新目录换不上时，先把旧目录换回来", async () => {
  const parent = fs.realpathSync(os.tmpdir()),
    dir = fs.mkdtempSync(path.join(parent, "yan-swap-midway-")),
    program = path.join(dir, "言"),
    staging = path.join(dir, "新包", "言");
  try {
    fs.mkdirSync(program, { recursive: true });
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(program, "package.json"), '{"version":"1.0.0"}');
    fs.writeFileSync(path.join(staging, "package.json"), '{"version":"2.0.0"}');
    const original = fs.renameSync;
    let calls = 0;
    fs.renameSync = (from, to) => {
      if (++calls === 2) {
        const error = new Error("新目录换不上");
        error.code = "EPERM";
        throw error;
      }
      return original(from, to);
    };
    try {
      await assert.rejects(
        swap(program, staging, () => {}, { attempts: 1 }),
        /新目录换不上/
      );
    } finally {
      fs.renameSync = original;
    }
    assert.equal(fs.readFileSync(path.join(program, "package.json"), "utf8"), '{"version":"1.0.0"}');
    assert.ok(fs.existsSync(staging));
  } finally {
    if (path.dirname(fs.realpathSync(dir)) !== parent || !path.basename(dir).startsWith("yan-swap-midway-")) throw Error("测试清理越界");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 执行器那一份临时 Node（Windows 上近 90 MB）跑完留一枚记号，由下一次启动回收；还在跑的、别的临时目录都不动
// 新版没通过探活、进程却还在：删它、挪它都是 EBUSY。等它腾出来再恢复，不把旧版丢在备份路径里
test("回滚时新版目录暂时删不掉：等它腾出来再恢复", async () => {
  const parent = fs.realpathSync(os.tmpdir()),
    dir = fs.mkdtempSync(path.join(parent, "yan-swap-retry-")),
    program = path.join(dir, "言"),
    staging = path.join(dir, "新包", "言");
  try {
    fs.mkdirSync(program, { recursive: true });
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(program, "package.json"), '{"version":"1.0.0"}');
    fs.writeFileSync(path.join(program, "旧版.txt"), "旧");
    fs.writeFileSync(path.join(staging, "package.json"), '{"version":"2.0.0"}');
    fs.writeFileSync(path.join(staging, "新版.txt"), "新");
    const { backup } = await swap(program, staging, () => {}, { attempts: 1 });
    const original = fs.rmSync;
    let busy = 2;
    fs.rmSync = (target, options) => {
      if (target === program && busy-- > 0) {
        const error = Error("目录被占用");
        error.code = "EBUSY";
        throw error;
      }
      return original(target, options);
    };
    const log = [];
    try {
      assert.equal(await restore(program, backup, message => log.push(message)), true);
    } finally {
      fs.rmSync = original;
    }
    assert.equal(fs.readFileSync(path.join(program, "package.json"), "utf8"), '{"version":"1.0.0"}');
    assert.equal(fs.existsSync(path.join(program, "新版.txt")), false);
    assert.equal(fs.existsSync(backup), false);
    assert.match(log.join("\n"), /恢复成功/);
  } finally {
    if (path.dirname(fs.realpathSync(dir)) !== parent || !path.basename(dir).startsWith("yan-swap-retry-")) throw Error("测试清理越界");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("探活失败只收回这一轮起的进程树，等它真退", async () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  const log = [];
  try {
    await stopLaunched(child, message => log.push(message));
    assert.throws(() => process.kill(child.pid, 0), /ESRCH/);
    assert.ok(
      log.some(line => line.includes("收回")),
      log.join("\n")
    );
  } finally {
    child.kill();
  }
});

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// 模拟便携包的启动链：启动器起了真正干活的那一个就退出（macOS 的 /usr/bin/open 与 start.command 正是这样），
// 探活与回滚都不能只盯启动器；旧版要接管原端口，还得等端口真空出来
const BRIDGE = `
const http = require("node:http");
const port = Number(process.argv[1]), version = process.argv[2];
const server = http.createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ version, pid: process.pid, work: {} }));
});
server.listen(port, "127.0.0.1");
setInterval(() => {}, 1000);
`;
const LAUNCHER = `
const { spawn } = require("node:child_process");
const child = spawn(process.execPath, ["-e", ${JSON.stringify(BRIDGE)}, process.argv[1], process.argv[2]], { detached: true, stdio: "ignore" });
child.unref();
process.exit(0);
`;

test("gone 超时为 0 也查一次：已退的进程不当成还在", async () => {
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  await new Promise(resolve => child.once("exit", resolve));
  assert.equal(await gone(child.pid, 0), true);
  const alive = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  try {
    assert.equal(await gone(alive.pid, 0), false);
  } finally {
    alive.kill();
  }
});

test("启动器已退出：不按旧 pid 去停，pid 被复用也不误伤", async () => {
  const alive = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
  const log = [];
  try {
    // 伪造一个已退出的启动器：exitCode 有值，pid 此刻正好属于另一个活进程
    await stopLaunched({ pid: alive.pid, exitCode: 0, signalCode: null }, message => log.push(message));
    assert.doesNotThrow(() => process.kill(alive.pid, 0), "与启动器旧 pid 相同的活进程没被停");
    assert.equal(
      log.some(line => line.includes("收回")),
      false,
      "没有可收的就不写这一句"
    );
  } finally {
    alive.kill();
  }
});

test("启动器先退出、桥接另起：探活认得真正那一个，失败时收掉它并等端口空出", async () => {
  const port = await freePort();
  let bridgePid = 0;
  const launcher = spawn(process.execPath, ["-e", LAUNCHER, String(port), "9.9.9"], { stdio: "ignore" });
  await new Promise(resolve => launcher.once("exit", resolve));
  const seen = new Set();
  try {
    const info = await waitStarted(port, "9.9.9", 1500, seen);
    assert.equal(info?.version, "9.9.9", "探活认得真正那一个");
    assert.equal(seen.size, 1, "另起的那一个记下了");
    [bridgePid] = seen;
    assert.equal(await portFree(port), false, "桥接仍占着端口");
    const log = [];
    await stopLaunched(launcher, message => log.push(message), [...seen]);
    assert.throws(() => process.kill(bridgePid, 0), /ESRCH/, "这一轮真正起的桥接已退出");
    assert.equal(await waitPortFree(port, 5000), true, "端口空出来了");
    assert.ok(
      log.some(line => line.includes("收回")),
      log.join("\n")
    );
    // 旧版在同一端口接管：版本对得上才算
    const old = spawn(process.execPath, ["-e", BRIDGE, String(port), "9.9.9"], { stdio: "ignore", detached: true });
    old.unref();
    try {
      assert.ok(await waitStarted(port, "9.9.9", 5000), "旧版接管原端口");
    } finally {
      await stopLaunched(null, () => {}, [old.pid]);
    }
  } finally {
    if (bridgePid && !(await gone(bridgePid, 0))) {
      try {
        process.kill(bridgePid, "SIGKILL");
      } catch {}
    }
  }
});

// 两页同时点「下载更新」：同一目标串行，后一路复用已验好的那份，不各自写同一个 .part
test("两页同时下载同一份更新包：串行后复用已验的那份，不撞 .part", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-download-")),
    file = path.join(dir, "yan-9.9.9-win-x64.zip"),
    zip = makeZip({ "package.json": '{"version":"9.9.9"}' }),
    digest = createHash("sha256").update(zip).digest("hex");
  try {
    let fetches = 0;
    const fetchImpl = async () => {
      fetches += 1;
      await new Promise(resolve => setTimeout(resolve, 30));
      return { response: new Response(zip, { status: 200, headers: { "content-length": String(zip.length) } }) };
    };
    const [a, b] = await Promise.all([
      downloadTo("http://example.com/x.zip", file, AbortSignal.timeout(5000), digest, fetchImpl),
      downloadTo("http://example.com/x.zip", file, AbortSignal.timeout(5000), digest, fetchImpl)
    ]);
    assert.equal(fs.readFileSync(file).equals(zip), true, "落盘的是完整的一份");
    assert.deepEqual(
      fs.readdirSync(dir).sort(),
      ["yan-9.9.9-win-x64.zip", "yan-9.9.9-win-x64.zip.sha256"].sort(),
      "没有残留的 .part；下载核过的摘要记在旁边"
    );
    assert.ok(a.bytes > 0 && b.bytes > 0);
    assert.equal(fetches, 1, "后一路复用已验好的那份，不再下一次");
    assert.equal(b.cached, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("一路取消只删自己的临时文件，不清到另一路", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-download-cancel-")),
    file = path.join(dir, "yan-9.9.9-win-x64.zip"),
    zip = makeZip({ "package.json": '{"version":"9.9.9"}' }),
    digest = createHash("sha256").update(zip).digest("hex");
  try {
    const fetchImpl = async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
      return { response: new Response(zip, { status: 200, headers: { "content-length": String(zip.length) } }) };
    };
    const [a, b] = await Promise.allSettled([
      downloadTo("http://example.com/x.zip", file, AbortSignal.timeout(5000), digest, async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
        throw Error("已取消");
      }),
      downloadTo("http://example.com/x.zip", file, AbortSignal.timeout(5000), digest, fetchImpl)
    ]);
    assert.equal(a.status, "rejected");
    assert.equal(b.status, "fulfilled");
    assert.equal(fs.readFileSync(file).equals(zip), true);
    assert.deepEqual(fs.readdirSync(dir).sort(), [path.basename(file), `${path.basename(file)}.sha256`].sort());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("排队等下载时取消：马上拒绝，第三路仍等第一路并复用缓存", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-download-queue-")),
    file = path.join(dir, "yan-9.9.9-win-x64.zip"),
    zip = makeZip({ "package.json": '{"version":"9.9.9"}' }),
    digest = createHash("sha256").update(zip).digest("hex"),
    entered = Promise.withResolvers(),
    release = Promise.withResolvers(),
    controller = new AbortController(),
    reason = Error("不等了");
  const requests = [];
  try {
    const first = downloadTo(url, file, undefined, digest, async () => {
      entered.resolve();
      await release.promise;
      return { response: new Response(zip) };
    });
    requests.push(first);
    await Promise.race([entered.promise, first]);

    let rejected;
    const second = downloadTo(url, file, controller.signal, "0".repeat(64), async () => assert.fail("已取消的一路不应再下载"));
    requests.push(second);
    void second.catch(error => (rejected = error));
    controller.abort(reason);
    // 第一份还卡在 fetch；等当前微任务排空，不靠计时猜它会不会先完成。
    await new Promise(setImmediate);
    assert.equal(rejected, reason, "取消不等第一路让出队列槽");

    let thirdFetched = false;
    const third = downloadTo(url, file, undefined, digest, async () => {
      thirdFetched = true;
      return { response: new Response(zip) };
    });
    requests.push(third);
    await new Promise(setImmediate);
    assert.equal(thirdFetched, false, "第三路不能越过第一路去下载");

    release.resolve();
    const [a, c] = await Promise.all([first, third]);
    assert.deepEqual(a, { file, bytes: zip.length, cached: false });
    assert.deepEqual(c, { file, bytes: zip.length, cached: true });
    assert.deepEqual(fs.readFileSync(file), zip);
    assert.deepEqual(fs.readdirSync(dir).sort(), [path.basename(file), `${path.basename(file)}.sha256`].sort());
  } finally {
    release.resolve();
    await Promise.allSettled(requests);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("核验更新缓存期间取消：不返回缓存命中，也不再下载", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-download-cache-")),
    file = path.join(dir, "yan-9.9.9-win-x64.zip"),
    zip = makeZip({ "package.json": '{"version":"9.9.9"}' }),
    digest = createHash("sha256").update(zip).digest("hex"),
    reading = Promise.withResolvers(),
    release = Promise.withResolvers(),
    controller = new AbortController(),
    reason = Error("不等校验了");
  let download;
  try {
    fs.writeFileSync(file, zip);
    t.mock.method(fs, "createReadStream", () =>
      Readable.from(
        (async function* () {
          reading.resolve();
          await release.promise;
          yield zip;
        })()
      )
    );
    download = downloadTo(url, file, controller.signal, digest, async () => assert.fail("不应重新下载"));
    await Promise.race([reading.promise, download]);
    controller.abort(reason);
    release.resolve();
    await assert.rejects(download, error => error === reason);
    assert.deepEqual(fs.readFileSync(file), zip);
  } finally {
    release.resolve();
    await Promise.allSettled([download]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 更新走 Node 默认的全局 agent：server.js 在 Node 24 上用 setGlobalProxyFromEnv 换过 http/https.globalAgent，
// 开系统代理时只有默认 agent 那条路会照代理出网。原先的 pinnedFetch 传 agent:false + 固定 lookup，
// 新建的 Agent 没带 proxyEnv、直接连 GitHub，直连不通时就超时。
function mockHttps(t, respond) {
  const calls = [],
    original = https.request;
  https.request = (url, options, callback) => {
    calls.push({ url: String(url?.href ?? url), options });
    const request = { on() {}, once() {}, end() {}, destroy() {} };
    queueMicrotask(() => {
      const { status = 200, headers = {}, body = "" } = respond(url, options),
        bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body)),
        incoming = Readable.from(bytes.length ? [bytes] : []);
      incoming.statusCode = status;
      incoming.headers = headers;
      incoming.rawHeaders = Object.entries(headers).flatMap(([name, value]) => [name, String(value)]);
      callback(incoming);
    });
    return request;
  };
  t.after(() => {
    https.request = original;
  });
  return calls;
}
function mockDns(t) {
  const original = dns.promises.lookup;
  dns.promises.lookup = async () => [{ address: "140.82.112.6", family: 4 }];
  t.after(() => {
    dns.promises.lookup = original;
  });
}
function fakeResponse() {
  const res = {
    status: 0,
    text: "",
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    on() {},
    once() {},
    removeListener() {},
    setHeader() {},
    writeHead(code) {
      res.status = code;
      res.headersSent = true;
    },
    end(chunk) {
      res.text = String(chunk || "");
      res.writableEnded = true;
    }
  };
  return res;
}

test("检查更新走默认全局 agent：不传 agent:false 与固定 lookup", async t => {
  mockDns(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-update-check-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const latest = {
    tag_name: "v1.10.0",
    draft: false,
    prerelease: false,
    assets: [
      {
        name: "yan-1.10.0-win-x64.zip",
        state: "uploaded",
        browser_download_url: "https://github.com/yan-systems/yan/releases/download/v1.10.0/yan-1.10.0-win-x64.zip"
      }
    ]
  };
  const calls = mockHttps(t, () => ({ status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify(latest) }));
  const res = fakeResponse();
  await routes({ version: "1.9.9", port: 0, storeRoot: () => dir, busy: () => "" }).openRoutes["POST /api/update/check"](
    Readable.from([Buffer.from("{}")]),
    res
  );
  assert.equal(res.status, 200, res.text);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.github.com/repos/yan-systems/yan/releases/latest");
  assert.equal(calls[0].options.agent, undefined, "用默认 globalAgent，才带得上 setGlobalProxyFromEnv 设的代理");
  assert.equal(calls[0].options.lookup, undefined, "不把代理主机钉到 GitHub 的 IP 上");
  assert.equal(calls[0].options.headers.Accept, "application/vnd.github+json");
});

test("下载更新只跟 GitHub 的主机：重定向逐跳复核，跳到表外不跟", async t => {
  mockDns(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-update-hosts-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const zip = makeZip({ "package.json": '{"version":"1.10.0"}' }),
    digest = createHash("sha256").update(zip).digest("hex"),
    name = "yan-1.10.0-win-x64.zip",
    url = "https://github.com/yan-systems/yan/releases/download/v1.10.0/" + name,
    cdn = "https://release-assets.githubusercontent.com/github-production-release-asset/1/abc",
    badName = "yan-1.10.1-win-x64.zip",
    badUrl = "https://github.com/yan-systems/yan/releases/download/v1.10.1/" + badName,
    badCdn = "https://evil.example/yan.zip";
  const calls = mockHttps(t, target => {
    if (target.href === url) return { status: 302, headers: { location: cdn } };
    if (target.href === badUrl) return { status: 302, headers: { location: badCdn } };
    return { status: 200, headers: { "content-length": String(zip.length) }, body: zip };
  });
  const file = path.join(dir, name),
    download = await downloadTo(url, file, AbortSignal.timeout(5000), digest);
  assert.equal(download.bytes, zip.length);
  assert.deepEqual(fs.readFileSync(file), zip);
  assert.deepEqual(
    calls.map(call => call.url),
    [url, cdn],
    "github.com 的发布包重定向到 GitHub 的 CDN 照常跟"
  );
  for (const call of calls) {
    assert.equal(call.options.agent, undefined);
    assert.equal(call.options.lookup, undefined);
  }
  const badFile = path.join(dir, badName),
    before = calls.length;
  await assert.rejects(downloadTo(badUrl, badFile, AbortSignal.timeout(5000), digest), /不允许访问 evil\.example/);
  assert.equal(calls.length, before + 1, "只发出 github.com 那一跳，不连表外主机");
  assert.equal(fs.existsSync(badFile), false);
});

test("执行器目录只回收跑完的，运行中与别的临时文件不动", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-sweep-"));
  try {
    const done = path.join(base, "yan-update-done"),
      running = path.join(base, "yan-update-running"),
      other = path.join(base, "other-finished");
    for (const dir of [done, running, other]) fs.mkdirSync(dir);
    fs.writeFileSync(path.join(done, "finished"), "t");
    fs.writeFileSync(path.join(other, "finished"), "t");
    fs.writeFileSync(path.join(running, "node.exe"), "x");
    assert.equal(sweepInstallers(base), 1);
    assert.equal(fs.existsSync(done), false);
    assert.equal(fs.existsSync(running), true);
    assert.equal(fs.existsSync(other), true);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// 换上新版后删不掉的旧程序目录（`<程序目录>.old-<时间戳>`）由下一次启动收：必须有执行器留下的凭据，
// 同级正常目录、版本相同或更高的副本都不动
test("旧程序目录只收名字对得上、版本比当前低的", () => {
  const parent = fs.realpathSync(os.tmpdir()),
    base = fs.mkdtempSync(path.join(parent, "yan-old-sweep-"));
  try {
    const program = path.join(base, "言"),
      make = (name, version) => {
        const dir = path.join(base, name);
        fs.mkdirSync(dir, { recursive: true });
        if (version) fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version }));
        return dir;
      };
    fs.mkdirSync(program, { recursive: true });
    fs.writeFileSync(path.join(program, "package.json"), JSON.stringify({ version: "1.4.18" }));
    const older = make("言.old-1765000000000", "1.4.17"),
      unrelated = make("言.old-1765000000004", "1.0.0"),
      same = make("言.old-1765000000001", "1.4.18"),
      newer = make("言.old-1765000000002", "1.4.19"),
      noSuffix = make("言.old", "0.0.1"),
      noTime = make("言.old-旧的一版", "0.0.1"),
      noPackage = make("言.old-1765000000003"),
      neighbour = make("别的目录", "1.0.0");
    // 旧目录里那份 Node 也照原样摆着：删的是整棵树，不是只挑几个文件
    const node = path.join(older, "node");
    fs.mkdirSync(node, { recursive: true });
    fs.writeFileSync(path.join(older, "言.exe"), "x");
    const marker = `${older}.yan-retired`;
    fs.writeFileSync(marker, JSON.stringify({ programDir: path.join(base, "不相干的程序"), version: "1.4.17" }));
    assert.equal(sweepOldPrograms(program, "1.4.18"), 0, "另一个安装位置的凭据不能用");
    fs.writeFileSync(marker, JSON.stringify({ programDir: path.resolve(program), version: "1.4.17" }));
    assert.equal(sweepOldPrograms(program, "1.4.18"), 1);
    assert.equal(fs.existsSync(marker), false);
    assert.equal(fs.existsSync(older), false, "版本低的那一份收掉了");
    assert.equal(fs.existsSync(node), false, "连它里面那份 Node 一起");
    for (const kept of [program, same, newer, noSuffix, noTime, noPackage, neighbour, unrelated])
      assert.equal(fs.existsSync(kept), true, `不动：${path.basename(kept)}`);
    // 认不出当前版本、或没有程序目录（源码里跑）时一个都不动
    assert.equal(sweepOldPrograms(program, "main"), 0);
    assert.equal(sweepOldPrograms("", "1.4.18"), 0);
    assert.equal(sweepOldPrograms(path.join(parent, "没有这个目录", "言"), "1.4.18"), 0);
  } finally {
    if (path.dirname(fs.realpathSync(base)) !== parent || !path.basename(base).startsWith("yan-old-sweep-")) throw Error("测试清理越界");
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// 更新那一趟若从不同大小写拼写启动（Windows 的 process.execPath 保留启动拼写），执行器写进凭据的 programDir 是小写那一种；
// 之后从正常拼写启动，比对也得认作同一处，否则约 200 MB 的 .old-* 备份连同凭据永远留着
test("旧程序目录凭据里的程序路径大小写不同也认作同一处", { skip: process.platform !== "win32" && "大小写不敏感只在 Windows 上" }, () => {
  const parent = fs.realpathSync(os.tmpdir()),
    base = fs.mkdtempSync(path.join(parent, "yan-old-case-"));
  try {
    const program = path.join(base, "Yan"),
      older = path.join(base, "Yan.old-1765000000000");
    for (const dir of [program, older]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: dir === program ? "1.4.18" : "1.4.17" }));
    }
    const marker = `${older}.yan-retired`;
    fs.writeFileSync(marker, JSON.stringify({ programDir: path.join(base, "yan"), version: "1.4.17" }));
    assert.equal(sweepOldPrograms(program, "1.4.18"), 1);
    assert.equal(fs.existsSync(older), false);
    assert.equal(fs.existsSync(marker), false);
  } finally {
    if (path.dirname(fs.realpathSync(base)) !== parent || !path.basename(base).startsWith("yan-old-case-")) throw Error("测试清理越界");
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("旧程序目录这一回仍删不掉就跳过，下次启动再试", () => {
  const parent = fs.realpathSync(os.tmpdir()),
    base = fs.mkdtempSync(path.join(parent, "yan-old-busy-")),
    program = path.join(base, "言"),
    older = path.join(base, "言.old-1765000000000");
  try {
    for (const dir of [program, older]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: dir === program ? "1.4.18" : "1.4.17" }));
    }
    const original = fs.rmSync;
    fs.rmSync = (target, options) => {
      if (target === older) {
        const error = Error("目录被占用");
        error.code = "EBUSY";
        throw error;
      }
      return original(target, options);
    };
    try {
      retireBackup(older, program, () => {});
      assert.equal(fs.existsSync(`${older}.yan-retired`), true, "执行器已经登记下次清理");
      fs.unlinkSync(path.join(older, "package.json"));
      assert.equal(sweepOldPrograms(program, "1.4.18"), 0, "删不掉不报错");
      assert.equal(fs.existsSync(older), true);
    } finally {
      fs.rmSync = original;
    }
    assert.equal(sweepOldPrograms(program, "1.4.18"), 1, "下一次启动就收掉");
    assert.equal(fs.existsSync(older), false);
  } finally {
    if (path.dirname(fs.realpathSync(base)) !== parent || !path.basename(base).startsWith("yan-old-busy-")) throw Error("测试清理越界");
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// 失败退出也要留记号：否则一份近 90 MB 的 Node 副本会永远躺在临时目录里
test("执行器失败退出也留完成记号", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-runner-"));
  try {
    // 按生产的样子把执行器复制到临时目录再跑：finished 写在它自己所在的目录
    const runner = path.join(dir, "runner.js");
    fs.copyFileSync(path.join("server", "update-runner.js"), runner);
    const params = path.join(dir, "params.json");
    fs.writeFileSync(
      params,
      JSON.stringify({
        pid: 0,
        port: 1,
        programDir: path.join(dir, "言"),
        zip: path.join(dir, "没有这个包.zip"),
        version: "9.9.9",
        target: "win-x64",
        log: path.join(dir, "log.txt"),
        noStart: true
      })
    );
    const result = spawnSync(process.execPath, [runner, params], { encoding: "utf8", timeout: 20000 });
    assert.notEqual(result.status, 0);
    assert.equal(fs.existsSync(path.join(dir, "finished")), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 报告 19：本轮启动的凭据是执行器留在安装目录里的一次性口令，桥接开机读走即删、在 bootstrap 里报回去
test("启动口令：读到即删，只认一次；没有、坏掉都当作没有", async () => {
  const { takeLaunchToken } = createRequire(import.meta.url)("../../server/update.js"),
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-token-"));
  try {
    assert.equal(takeLaunchToken(dir), "", "没有口令文件时为空");
    assert.equal(takeLaunchToken(""), "", "程序目录不明时为空");
    fs.writeFileSync(path.join(dir, ".yan-launch.json"), JSON.stringify({ token: "abc123", at: Date.now() }));
    assert.equal(takeLaunchToken(dir), "abc123");
    assert.equal(fs.existsSync(path.join(dir, ".yan-launch.json")), false, "读过就删，只管一次");
    assert.equal(takeLaunchToken(dir), "", "删掉之后再来一次就没了");
    fs.writeFileSync(path.join(dir, ".yan-launch.json"), "{ 不是 JSON");
    assert.equal(takeLaunchToken(dir), "", "坏掉的不认");
    fs.writeFileSync(path.join(dir, ".yan-launch.json"), JSON.stringify({ token: 42 }));
    assert.equal(takeLaunchToken(dir), "", "不是字符串的不认");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("更新目录里下了一半的残件：放过一天以上的收掉，新的留着", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-part-"));
  try {
    const stale = [
        "yan-1.10.0-win-x64.zip.part-42-abc123-deadbe",
        "yan-1.10.0-mac-arm64.zip.part-42-abc123-i",
        "yan-1.10.1-mac-arm64.zip.part-42-abc123-",
        "yan-1.10.0-win-x64.zip.sha256.part-42"
      ],
      fresh = ["yan-1.11.0-win-x64.zip.part-43-def456-cafeba", "yan-1.11.0-win-x64.zip.sha256.part-43"],
      unrelated = [
        "yan-1.9.0-win-x64.zip",
        "手工备份.part-notes",
        "yan-1.10.0-win-x64.zip.part-42-abc123-backups",
        "yan-1.10.0-win-x64.zip.sha256.part-abc"
      ],
      dirName = "yan-1.10.0-win-x64.zip.part-42-abc123-abcdef",
      now = Date.now(),
      oldTime = new Date(now - 2 * 24 * 60 * 60 * 1000);
    for (const name of [...stale, ...unrelated]) {
      const file = path.join(dir, name);
      fs.writeFileSync(file, "x");
      fs.utimesSync(file, oldTime, oldTime);
    }
    for (const name of fresh) fs.writeFileSync(path.join(dir, name), "x");
    fs.mkdirSync(path.join(dir, dirName));
    fs.utimesSync(path.join(dir, dirName), oldTime, oldTime);
    // 目录读不出来时照旧返回 0，不抛
    assert.equal(sweepPartialPackages(path.join(dir, "没有这一层"), now), 0);
    assert.equal(sweepPartialPackages(dir, now), stale.length);
    for (const name of stale) assert.equal(fs.existsSync(path.join(dir, name)), false, name);
    for (const name of [...fresh, ...unrelated, dirName]) assert.equal(fs.existsSync(path.join(dir, name)), true, name);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("更新缓存只回收过了一天的旧版常规包和摘要", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-old-package-"));
  const now = Date.now();
  const old = new Date(now - 25 * 60 * 60 * 1000);
  const retired = ["yan-1.4.9-win-x64.zip", "yan-1.4.9-win-x64.zip.sha256", "yan-1.3.99-mac-arm64.zip"];
  const kept = [
    "yan-1.4.10-win-x64.zip",
    "yan-1.4.11-win-x64.zip.sha256",
    "yan-01.4.9-win-x64.zip",
    "yan-1.4.9-linux-x64.zip",
    "yan-1.4.9-win-x64.zip.bak",
    "yan-1.4.9-win-x64.zip.part-100-aaa-bbb"
  ];
  const fresh = "yan-1.4.8-win-x64.zip";
  const nested = "yan-1.4.7-win-x64.zip";
  try {
    for (const file of [...retired, ...kept]) {
      const item = path.join(dir, file);
      fs.writeFileSync(item, "test");
      fs.utimesSync(item, old, old);
    }
    fs.writeFileSync(path.join(dir, fresh), "new");
    fs.mkdirSync(path.join(dir, nested));
    assert.equal(sweepOldPackages(dir, "not-a-version", now), 0);
    assert.equal(sweepOldPackages(dir, "1.4.10", now), retired.length);
    assert.deepEqual(fs.readdirSync(dir).sort(), [...kept, fresh, nested].sort());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("更新目录是指向别处的目录联接时清扫照样穿过", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-old-package-link-"));
  const real = path.join(base, "real"),
    dir = path.join(base, "更新");
  try {
    fs.mkdirSync(real);
    const zip = path.join(real, "yan-1.4.9-win-x64.zip");
    fs.writeFileSync(zip, "old");
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    fs.utimesSync(zip, old, old);
    fs.symlinkSync(real, dir, process.platform === "win32" ? "junction" : "dir");
    assert.equal(sweepOldPackages(dir, "1.4.10"), 1);
    assert.equal(fs.existsSync(zip), false);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
