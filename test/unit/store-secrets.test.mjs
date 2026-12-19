// 存储根里的配置与登录文件（内有 API Key 与令牌）：文件工具、检索、指令一律不碰，不论档位与沙箱；
// 只认桥接此刻的存储根——开发言自己时仓库里写到「配置.json」字样的指令照常
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { Readable } from "node:stream";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const createWork = require("../../server/work/index.js");
const { screenStorePath, screenStoreRoot, screenStoreCommand } = require("../../server/sandbox.js");

const win = process.platform === "win32",
  R = win ? "E:\\聊天记录\\.yan" : "/Users/a/聊天记录/.yan",
  J = (...p) => path.join(R, ...p),
  project = win ? "E:\\项目\\言" : "/Users/a/project",
  onlyWindows = { skip: !win && "用例写的是 Windows 路径" };

test("screenStoreCommand：点名配置、备份、登录文件且靠近存储根的拦下，别处的同名字样放行", () => {
  for (const [command, workdir] of win
    ? [
        [`Get-Content "${J("配置.json")}"`, "D:\\x"],
        ["type ..\\配置.json", J("卷宗")],
        ["Get-Content $HOME\\.yan\\配置备份\\a.json", "E:\\项目\\言"],
        ["cat E:/聊天记录/.yan/*", "E:\\项目\\言"],
        [`Get-Content "${J("ChatGPT 登录.json")}"`, "D:\\x"]
      ]
    : [
        [`cat "${J("配置.json")}"`, "/tmp/x"],
        ["cat ../配置.json", J("卷宗")],
        ["cat $HOME/.yan/配置备份/a.json", project],
        ["cat ~/.yan/配置.json", project],
        [`cat ${R}/*`, project],
        [`cat "${J("ChatGPT 登录.json")}"`, "/tmp/x"]
      ])
    assert.ok(screenStoreCommand(command, R, workdir), command);
  for (const [command, workdir] of [
    ['rg "配置.json" server', project],
    [`${win ? "Get-ChildItem" : "ls"} ${J("卷宗")}`, project],
    [`${win ? "Get-Content" : "cat"} ${J("卷宗", "报告.md")}`, J("卷宗")]
  ])
    assert.equal(screenStoreCommand(command, R, workdir), null, command);
  assert.equal(screenStoreCommand(`Get-Content "${J("配置.json")}"`, "", "D:\\x"), null, "没给存储根不判");
});

test("screenStorePath：根下这几样（含备份目录里的）拦下，卷宗里同名的放行，大小写不论", onlyWindows, () => {
  for (const p of [J("配置.json"), J("配置备份", "2026.json"), J("ChatGPT 登录.json"), "e:\\聊天记录\\.YAN\\配置.JSON"])
    assert.ok(screenStorePath(p, R), p);
  // Windows 的数据流写法碰的是同一件文件本身：剥掉再比，别让它绕过这一道
  for (const p of [J("配置.json::$DATA"), J("ChatGPT 登录.json::$DATA"), "e:\\聊天记录\\.YAN\\配置.JSON:stream"])
    assert.ok(screenStorePath(p, R), p);
  for (const p of [J("卷宗", "a.md"), J("卷宗", "配置.json"), J("对话"), J("卷宗", "配置.json::$DATA")])
    assert.equal(screenStorePath(p, R), null, p);
});

test("screenStorePath：跨平台按目标根形状判冒号与数据流（POSIX 冒号保留，Windows ADS 剥离）", () => {
  const colon = "/tmp/user:data/.yan";
  assert.ok(screenStorePath(`${colon}/配置.json`, colon));
  assert.equal(screenStorePath(`${colon}/卷宗/配置.json`, colon), null);
  const winRoot = "E:\\聊天记录\\.yan";
  assert.ok(screenStorePath("e:\\聊天记录\\.YAN\\配置.JSON::$DATA", winRoot));
  assert.ok(screenStorePath("e:\\聊天记录\\.YAN\\ChatGPT 登录.json:stream", winRoot));
  assert.ok(screenStoreCommand('Get-Content "e:\\聊天记录\\.YAN\\配置.JSON::$DATA"', winRoot, "D:\\x"));
});

const root = path.resolve("test/.tmp/store-secrets"),
  archive = path.join(root, "卷宗");
rmSync(root, { recursive: true, force: true });
mkdirSync(path.join(root, "配置备份"), { recursive: true });
mkdirSync(archive, { recursive: true });
writeFileSync(path.join(root, "配置.json"), '{"apiKey":"sk-canary"}');
writeFileSync(path.join(root, "配置备份", "a.json"), '{"apiKey":"sk-canary"}');
writeFileSync(path.join(archive, "笔记.md"), "sk-canary 是测试用的字样\n");
after(() => rmSync(root, { recursive: true, force: true }));
const work = createWork({ archiveHome: () => archive, workHome: () => archive, storeRoot: () => root, toolEnv: env => env });
async function send(urlPath, body) {
  const req = Readable.from([Buffer.from(JSON.stringify({ workdir: archive, ...body }))]);
  let status = 0,
    text = "";
  const res = {
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    on() {},
    once() {},
    setHeader() {},
    writeHead(code) {
      status = code;
      this.headersSent = true;
    },
    end(chunk) {
      text = String(chunk || "");
      this.writableEnded = true;
    }
  };
  await work.routes[urlPath](req, res);
  return { status, data: JSON.parse(text || "{}") };
}
const call = (route, body) => send(`POST /api/work/${route}`, body);

test("宽档、没开沙箱也拦：读、写配置，读备份", async () => {
  for (const [route, body] of [
    ["read", { path: path.join(root, "配置.json"), roam: true, permission: "auto" }],
    ["read", { path: path.join(root, "配置备份", "a.json"), roam: true, permission: "review" }],
    ["write", { path: path.join(root, "配置.json"), content: "{}", roam: true, permission: "auto" }],
    // 数据流写法（配置.json::$DATA）碰的是同一件文件本身，不能借它把 Key 读出来（只有 Windows 上才是）
    ...(process.platform === "win32" ? [["read", { path: `${path.join(root, "配置.json")}::$DATA`, roam: true, permission: "auto" }]] : [])
  ]) {
    const { status, data } = await call(route, body);
    assert.notEqual(status, 200, `${route} ${body.path}`);
    assert.match(data.error, /配置与登录文件/);
  }
});

test("检索从存储根搜起：卷宗里的命中照给，配置与备份里的不带出来", async () => {
  const { status, data } = await call("search", { path: root, query: "sk-canary", roam: true, permission: "auto" });
  assert.equal(status, 200);
  assert.deepEqual(
    data.matches.map(m => path.basename(m.file)),
    ["笔记.md"]
  );
});

test("指令点名存储根的配置：径行、不开沙箱也不跑", async () => {
  const command = process.platform === "win32" ? "Get-Content ..\\配置.json" : "cat ../配置.json",
    { status, data } = await call("run", { command, permission: "auto", sandbox: false });
  assert.notEqual(status, 200);
  assert.match(data.error, /配置与登录文件/);
});

test("screenStorePath：UNC 共享目录作为存储根时，剥离数据流后仍保留 \\\\ 前缀", onlyWindows, () => {
  const uncRoot = "\\\\server\\share\\.yan";
  assert.ok(screenStorePath("\\\\server\\share\\.yan\\配置.json", uncRoot));
  assert.ok(screenStorePath("\\\\server\\share\\.yan\\配置.json::$DATA", uncRoot));
});

test(
  "screenStorePath：POSIX 平台上存储根下这几样拦下，卷宗里同名的放行",
  { skip: process.platform === "win32" && "只在非 Windows 上成立" },
  () => {
    const root = "/Users/a/聊天记录/.yan",
      j = (...p) => path.join(root, ...p);
    for (const p of [j("配置.json"), j("配置备份", "2026.json"), j("ChatGPT 登录.json"), "/Users/a/聊天记录/.YAN/配置.JSON"])
      assert.ok(screenStorePath(p, root), p);
    for (const p of [j("卷宗", "a.md"), j("卷宗", "配置.json"), j("对话")]) assert.equal(screenStorePath(p, root), null, p);
  }
);

// ── 存储根本身：删掉或搬走整棵树（12-09 体检第 1 条） ──
test("screenStoreRoot：根本身与它的上级算，根里面的不算", () => {
  const parent = path.dirname(R),
    J卷宗 = J("卷宗");
  for (const p of [R, parent, `${R}${path.sep}`]) assert.ok(screenStoreRoot(p, R), p);
  assert.ok(screenStoreRoot("..", R, J卷宗), "卷宗里的 .. 就是根");
  assert.ok(screenStoreRoot(".." + path.sep + "..", R, J("工作")), "从上两层看，根本身在里头");
  assert.equal(screenStoreRoot(J卷宗, R, J卷宗), null);
  assert.equal(screenStoreRoot(J("卷宗", "a.md"), R, J卷宗), null);
  assert.equal(screenStoreRoot(path.join(parent, "别处"), R, parent), null);
  assert.equal(screenStoreRoot("", R, J卷宗), null);
});

test("screenStoreCommand：删或搬存储根本身整棵树都拦，宽严两档同一道", () => {
  for (const [command, workdir] of win
    ? [
        ["Remove-Item -Recurse ..", J("卷宗")],
        ["ri -r -fo ..", J("工作")],
        ["Remove-Item -Recurse .yan", path.dirname(R)],
        ["rd /s /q .yan", path.dirname(R)],
        ["Move-Item .. D:\\x", J("卷宗")],
        ["mv .. D:\\x", J("卷宗")],
        ["ren .yan yan-旧", path.dirname(R)]
      ]
    : [
        ["rm -rf ..", J("卷宗")],
        ["rm -rf .yan", path.dirname(R)],
        ["mv .. /tmp/x", J("卷宗")],
        ["mv .yan yan-旧", path.dirname(R)]
      ])
    assert.match(screenStoreCommand(command, R, workdir) || "", /存储根/, command);
});

test("screenStoreCommand：根里面的清理、以及把东西挪进根里，照旧放行", () => {
  for (const [command, workdir] of win
    ? [
        ["Remove-Item -Recurse .\\build", J("卷宗")],
        ["Remove-Item -Recurse dist", project],
        ["Move-Item .\\a.md ..", J("卷宗")],
        ["Move-Item .. D:\\x", project]
      ]
    : [
        ["rm -rf ./build", J("卷宗")],
        ["rm -rf dist", project],
        ["mv ./a.md ..", J("卷宗")],
        // 上层不包着存储根才放行：/Users/a 是 /Users/a/聊天记录/.yan 的上级，挪它照拦（另有用例钉）
        ["mv .. /tmp/x", "/tmp/work"]
      ])
    assert.equal(screenStoreCommand(command, R, workdir), null, command);
});

test("卷宗接口：改名、删除存储根本身与根里的配置都拒，卷宗里的文件照删", async () => {
  const parent = path.dirname(root);
  for (const [url, body] of [
    ["POST /api/archive/remove", { root: parent, path: path.basename(root) }],
    ["POST /api/archive/move", { root: parent, path: path.basename(root), name: "旧存储" }],
    ["POST /api/archive/move", { root, path: "配置.json", name: "配置-改.json" }],
    ["POST /api/archive/remove", { root, path: "配置备份" }]
  ]) {
    const { status, data } = await send(url, body);
    assert.notEqual(status, 200, url);
    assert.match(data.error, /存储根|配置与登录文件/, url);
  }
  writeFileSync(path.join(archive, "临时.txt"), "x");
  const { status, data } = await send("POST /api/archive/remove", { root: archive, path: "临时.txt" });
  assert.equal(status, 200, data.error);
});
