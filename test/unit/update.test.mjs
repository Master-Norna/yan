import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const { selectRelease, releaseName, programDirOf, sweepInstallers, downloadTo } = createRequire(import.meta.url)("../../server/update.js");
const { extractZip, swap, restore, stopLaunched } = createRequire(import.meta.url)("../../server/update-runner.js");
const name = "yan-1.10.0-win-x64.zip";
const url = "https://github.com/Master-Norna/yan/releases/download/v1.10.0/" + name;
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
    macUrl = "https://github.com/Master-Norna/yan/releases/download/v1.10.0/" + macName;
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
    url: "https://github.com/Master-Norna/yan/releases/download/v1.4.13/yan-1.4.13-win-x64.zip"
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
    assert.deepEqual(fs.readdirSync(dir), ["yan-9.9.9-win-x64.zip"], "没有残留的 .part");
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
    assert.deepEqual(fs.readdirSync(dir), ["yan-9.9.9-win-x64.zip"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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
