// 桥接的检查点（server/checkpoints.js）：记下目录此刻的样子、对照、退回；不进 .gitignore、.git/info/exclude 与 node_modules，改了忽略规则也不删它们；第二回只读变了的；
// 对话删了册跟着删、没人用的对象清掉
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const createCheckpoints = createRequire(import.meta.url)("../../server/checkpoints.js");
const { ignoreRule, ignored } = createCheckpoints;

async function serve(home, options = {}) {
  const points = createCheckpoints({ home: () => home, ...options });
  const server = http.createServer((req, res) => points.routes[`POST ${req.url}`](req, res)).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const post = (route, body) =>
    fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: "POST", body: JSON.stringify(body) }).then(async r => ({
      status: r.status,
      ...(await r.json())
    }));
  return { post, points, close: () => new Promise(resolve => server.close(resolve)) };
}
async function restore(post, key) {
  const { version } = await post("/api/checkpoint/diff", key);
  return post("/api/checkpoint/restore", { ...key, version });
}
function tree(dir, rel = "") {
  const out = {};
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const sub = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(out, tree(path.join(dir, entry.name), sub), { [`${sub}/`]: true });
    else out[sub] = fs.readFileSync(path.join(dir, entry.name), "utf8");
  }
  return out;
}
const write = (root, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};

// 报告线索：检查点按目录取短码时用的是字面路径，root-lock 用的是真实路径。
// 同一处经目录联接换一种写法进来，会算成另一份册，旧检查点就看不见了。
test("同一目录经目录联接换一种写法：检查点落在同一份册里", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-link-")),
    root = path.join(base, "真身"),
    link = path.join(base, "链进来的"),
    home = path.join(base, "检查点");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "a.txt"), "一");
  fs.symlinkSync(root, link, process.platform === "win32" ? "junction" : "dir");
  const { post, close } = await serve(home);
  try {
    assert.equal((await post("/api/checkpoint/take", { root, conversation: "c1", answer: "m1" })).status, 200);
    assert.equal((await post("/api/checkpoint/take", { root: link, conversation: "c1", answer: "m1" })).status, 200);
    assert.deepEqual(fs.readdirSync(home), [fs.readdirSync(home)[0]], "同一处只该有一份册");
    // 从任一写法都对得上那一刻
    fs.writeFileSync(path.join(root, "a.txt"), "二");
    const { changes } = await post("/api/checkpoint/diff", { root: link, conversation: "c1", answer: "m1" });
    assert.deepEqual(
      changes.map(c => `${c.kind} ${c.path}`),
      ["changed a.txt"]
    );
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("记下、对照、退回：改了的改回、删了的补回、新出的删去（连同新出的空夹），忽略的不动", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点"));
  try {
    write(root, "a.txt", "一");
    write(root, "src/b.js", "二");
    write(root, "src/keep/c.md", "三");
    write(root, ".gitignore", "*.log\ndata/\n");
    write(root, ".git/info/exclude", "drafts/\n");
    write(root, "drafts/sketch.png", "草图旧");
    write(root, "run.log", "日志旧");
    write(root, "data/big.bin", "数据旧");
    write(root, "node_modules/x/index.js", "依赖旧");
    const before = tree(root);
    const took = await post("/api/checkpoint/take", { root, conversation: "c1", answer: "m1" });
    assert.equal(took.status, 200, JSON.stringify(took));
    assert.equal(took.files, 4); // a.txt、.gitignore、src/b.js、src/keep/c.md
    // 这一答之后：改、删、新建（带新夹），忽略的几处也动了
    write(root, "a.txt", "改过");
    fs.rmSync(path.join(root, "src/b.js"));
    write(root, "new/deep/d.txt", "新");
    write(root, "src/keep/e.txt", "新件");
    write(root, "run.log", "日志新");
    write(root, "data/big.bin", "数据新");
    write(root, "node_modules/x/index.js", "依赖新");
    write(root, "drafts/sketch.png", "草图新");
    const { changes } = await post("/api/checkpoint/diff", { root, conversation: "c1", answer: "m1" });
    assert.deepEqual(
      changes.map(c => `${c.kind} ${c.path}`),
      ["changed a.txt", "added new/deep/d.txt", "removed src/b.js", "added src/keep/e.txt"]
    );
    const done = await restore(post, { root, conversation: "c1", answer: "m1" });
    assert.deepEqual([done.restored, done.removed, done.failed], [2, 2, []]);
    const after = tree(root);
    assert.equal(after["a.txt"], "一");
    assert.equal(after["src/b.js"], "二");
    assert.equal(after["new/"], undefined, "新出的空夹删去");
    assert.equal(after["src/keep/"], true, "那一刻就有的夹留着");
    // 忽略的照此刻的样子留着
    assert.equal(after["run.log"], "日志新");
    assert.equal(after["data/big.bin"], "数据新");
    assert.equal(after["node_modules/x/index.js"], "依赖新");
    assert.equal(after["drafts/sketch.png"], "草图新", ".git/info/exclude 里写的同 .gitignore");
    for (const rel of Object.keys(before)) if (!/log|data|node_modules|drafts/.test(rel)) assert.equal(after[rel], before[rel], rel);
    assert.deepEqual((await post("/api/checkpoint/diff", { root, conversation: "c1", answer: "m1" })).changes, []);
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test(".gitignore 写着 .yan/ 时，图仍进快照、跟着退回；同目录的日志与探针不搬进去", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" };
  try {
    write(root, ".gitignore", ".yan/\n");
    write(root, "src/a.js", "代码");
    write(root, ".yan/图.json", '{"root":"第一版"}');
    write(root, ".yan/记忆.md", "目录记忆");
    write(root, ".yan/检查探针/run-all.ps1", "探针");
    write(root, ".yan/全面检查.log", "日志");
    const took = await post("/api/checkpoint/take", key);
    assert.equal(took.status, 200, JSON.stringify(took));
    assert.equal(took.files, 3, "只收 .gitignore、src/a.js 与 .yan/图.json");
    // 这一答改了图；.yan 下没进快照的几件也跟着变了、还多出一件
    write(root, ".yan/图.json", '{"root":"第二版"}');
    write(root, ".yan/记忆.md", "改过的记忆");
    write(root, ".yan/检查探针/run-all.ps1", "改过的探针");
    write(root, ".yan/新日志.log", "新");
    const { changes } = await post("/api/checkpoint/diff", key);
    assert.deepEqual(
      changes.map(c => `${c.kind} ${c.path}`),
      ["changed .yan/图.json"],
      "确认窗只列图这一件"
    );
    const done = await restore(post, key);
    assert.deepEqual([done.restored, done.removed, done.failed], [1, 0, []]);
    assert.equal(fs.readFileSync(path.join(root, ".yan/图.json"), "utf8"), '{"root":"第一版"}', "图跟着退回");
    // .yan 下没进快照的照此刻的样子留着：改了的不改回、新出的不删
    assert.equal(fs.readFileSync(path.join(root, ".yan/记忆.md"), "utf8"), "改过的记忆");
    assert.equal(fs.readFileSync(path.join(root, ".yan/检查探针/run-all.ps1"), "utf8"), "改过的探针");
    assert.equal(fs.readFileSync(path.join(root, ".yan/新日志.log"), "utf8"), "新");
    assert.equal(fs.readFileSync(path.join(root, "src/a.js"), "utf8"), "代码");
    assert.deepEqual((await post("/api/checkpoint/diff", key)).changes, []);
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("改名前的 .yan/意.json 也进快照、跟着退回", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" };
  try {
    write(root, ".gitignore", ".yan/\n");
    write(root, ".yan/意.json", '{"root":"旧名第一版"}');
    const took = await post("/api/checkpoint/take", key);
    assert.equal(took.status, 200);
    assert.equal(took.files, 2, "只收 .gitignore 与 .yan/意.json");
    write(root, ".yan/意.json", '{"root":"旧名第二版"}');
    const { changes } = await post("/api/checkpoint/diff", key);
    assert.deepEqual(
      changes.map(c => `${c.kind} ${c.path}`),
      ["changed .yan/意.json"],
      "旧名也照收"
    );
    const done = await restore(post, key);
    assert.deepEqual(done.failed, []);
    assert.equal(fs.readFileSync(path.join(root, ".yan/意.json"), "utf8"), '{"root":"旧名第一版"}', "旧名照旧跟着退回");
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("忽略的 .yan 已存在但图尚未创建：退回删去新图，保留记忆与新日志", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" };
  try {
    write(root, ".gitignore", ".yan/\n");
    write(root, ".yan/记忆.md", "目录记忆");
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    write(root, ".yan/图.json", '{"root":"新建的图"}');
    write(root, ".yan/新日志.log", "新日志");
    const { changes } = await post("/api/checkpoint/diff", key);
    assert.deepEqual(
      changes.map(change => `${change.kind} ${change.path}`),
      ["added .yan/图.json"]
    );
    const done = await restore(post, key);
    assert.deepEqual([done.restored, done.removed, done.failed], [0, 1, []]);
    assert.equal(fs.existsSync(path.join(root, ".yan/图.json")), false);
    assert.equal(fs.readFileSync(path.join(root, ".yan/记忆.md"), "utf8"), "目录记忆");
    assert.equal(fs.readFileSync(path.join(root, ".yan/新日志.log"), "utf8"), "新日志");
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test(".gitignore 里的 .yan/ 后来去掉，新露出来的兄弟不会被当成这一答新加的删掉", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" };
  try {
    write(root, ".gitignore", ".yan/\n");
    write(root, ".yan/图.json", '{"root":"第一版"}');
    write(root, ".yan/记忆.md", "目录记忆");
    const took = await post("/api/checkpoint/take", key);
    assert.equal(took.status, 200, JSON.stringify(took));
    assert.equal(took.files, 2, "只收 .gitignore 与 .yan/图.json");
    // 忽略规则后来去掉了：.yan 从此照常遍历，那一刻没记下的兄弟这一刻露出来
    write(root, ".gitignore", "");
    write(root, ".yan/新日志.log", "新");
    write(root, ".yan/图.json", '{"root":"第二版"}');
    const { changes } = await post("/api/checkpoint/diff", key);
    assert.deepEqual(
      changes.map(c => `${c.kind} ${c.path}`),
      ["changed .gitignore", "changed .yan/图.json"],
      "新露出来的兄弟不列进来"
    );
    const done = await restore(post, key);
    assert.deepEqual(done.failed, []);
    assert.equal(fs.readFileSync(path.join(root, ".yan/新日志.log"), "utf8"), "新", "退回不删它");
    assert.equal(fs.readFileSync(path.join(root, ".yan/记忆.md"), "utf8"), "目录记忆", "那一刻没记下的不碰");
    assert.equal(fs.readFileSync(path.join(root, ".yan/图.json"), "utf8"), '{"root":"第一版"}', "图照旧跟着退回");
    assert.equal(fs.readFileSync(path.join(root, ".gitignore"), "utf8"), ".yan/\n");
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("第二回只读变了的；没变的子目录与内容共用对象；对话删了册与独有的对象跟着清", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    home = path.join(base, "检查点"),
    { post, points, close } = await serve(home);
  try {
    for (let i = 0; i < 20; i++) write(root, `lib/${i}.txt`, `件 ${i}`);
    write(root, "main.txt", "第一版");
    assert.equal((await post("/api/checkpoint/take", { root, conversation: "c1", answer: "m1" })).read, 21);
    const objects = () => fs.readdirSync(home, { recursive: true }).filter(name => /对象[\\/][0-9a-f]{2}[\\/]/.test(name)).length;
    const first = objects();
    write(root, "main.txt", "第二版");
    const second = await post("/api/checkpoint/take", { root, conversation: "c2", answer: "m2" });
    assert.equal(second.read, 1, "只读了改过的那一件");
    assert.equal(objects(), first + 2, "多出新内容与新的根目录对象，lib 的子树共用");
    // 退回到 c1 那一刻：main.txt 回到第一版
    await restore(post, { root, conversation: "c1", answer: "m1" });
    assert.equal(fs.readFileSync(path.join(root, "main.txt"), "utf8"), "第一版");
    // 删 c2：它独有的「第二版」与它的根目录对象清掉，c1 的照旧退得回
    await points.dropConversation("c2");
    assert.equal(objects(), first);
    write(root, "main.txt", "乱改");
    await restore(post, { root, conversation: "c1", answer: "m1" });
    assert.equal(fs.readFileSync(path.join(root, "main.txt"), "utf8"), "第一版");
    const gone = await post("/api/checkpoint/diff", { root, conversation: "c2", answer: "m2" });
    assert.equal(gone.status, 400);
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("首拍还在队列里时删掉对话：拍完也不落册，别的对话照常", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    home = path.join(base, "检查点"),
    deleted = new Set(),
    { post, points, close } = await serve(home, { deleted: id => deleted.has(id) });
  try {
    for (let i = 0; i < 200; i++) write(root, `src/${i}.txt`, `件 ${i}`);
    // 拍摄先入队、删除后到：等它拍完再看有没有落下那一册
    const taking = post("/api/checkpoint/take", { root, conversation: "c1", answer: "m1" });
    deleted.add("c1");
    await points.dropConversation("c1");
    const took = await taking;
    assert.equal(took.status, 200, JSON.stringify(took));
    const books = () =>
      fs.existsSync(home) ? fs.readdirSync(home, { recursive: true }).filter(name => /册[\\/].+\.json$/.test(name)) : [];
    assert.deepEqual(books(), [], "删掉的对话不该留下册");
    // 另一段对话照常拍：别人删它的不牵连
    assert.equal((await post("/api/checkpoint/take", { root, conversation: "c2", answer: "m2" })).status, 200);
    assert.equal(books().length, 1);
    // 删除记录仍在时晚到的旧请求不收；恢复清掉记录后，立即拍新答，不等任意时长。
    assert.equal((await post("/api/checkpoint/take", { root, conversation: "c1", answer: "late" })).discarded, true);
    deleted.delete("c1");
    assert.equal((await post("/api/checkpoint/take", { root, conversation: "c1", answer: "m3" })).discarded, undefined);
    assert.equal(books().filter(name => name.includes("c1~m3")).length, 1);
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("拍摄途中删除又恢复：旧拍摄不复活，新答立即能拍", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, points, close } = await serve(path.join(base, "检查点")),
    original = fs.promises.stat;
  let entered, release;
  const started = new Promise(resolve => (entered = resolve)),
    paused = new Promise(resolve => (release = resolve));
  write(root, "a.txt", "原件");
  fs.promises.stat = async (...args) => {
    if (args[0] === path.join(root, "a.txt")) {
      entered();
      await paused;
    }
    return original(...args);
  };
  try {
    const taking = post("/api/checkpoint/take", { root, conversation: "c1", answer: "old" });
    await started;
    await points.dropConversation("c1");
    release();
    assert.equal((await taking).discarded, true, "旧拍摄即使在恢复后才完成也不落册");
    fs.promises.stat = original;
    assert.equal((await post("/api/checkpoint/take", { root, conversation: "c1", answer: "new" })).discarded, undefined);
    assert.equal((await post("/api/checkpoint/diff", { root, conversation: "c1", answer: "new" })).status, 200);
  } finally {
    release();
    fs.promises.stat = original;
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("夹换成链接、文件换成夹、空夹建删：退回不越出目录、不留临时文件", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    outside = path.join(base, "outside"),
    { post, close } = await serve(path.join(base, "检查点"));
  const key = { root, conversation: "c1", answer: "m1" };
  try {
    write(root, "sub/f.txt", "原件");
    write(root, "file", "原文件");
    fs.mkdirSync(path.join(root, "empty"));
    write(outside, "f.txt", "外头的");
    await post("/api/checkpoint/take", key);
    // sub 换成指向目录之外的联接；file 换成夹；empty 删了，另建一个空夹
    fs.rmSync(path.join(root, "sub"), { recursive: true });
    fs.symlinkSync(outside, path.join(root, "sub"), "junction");
    fs.rmSync(path.join(root, "file"));
    write(root, "file/inner.txt", "夹里的");
    fs.rmdirSync(path.join(root, "empty"));
    fs.mkdirSync(path.join(root, "fresh"));
    const { changes } = await post("/api/checkpoint/diff", key);
    assert.deepEqual(
      changes.map(c => `${c.kind} ${c.path}`),
      ["removed empty/", "removed file", "added file/inner.txt", "added fresh/", "removed sub/f.txt"]
    );
    const done = await restore(post, key);
    assert.deepEqual(done.failed, []);
    assert.equal(fs.readFileSync(path.join(outside, "f.txt"), "utf8"), "外头的", "没顺着联接写到目录之外");
    assert.equal(fs.lstatSync(path.join(root, "sub")).isSymbolicLink(), false);
    const after = tree(root);
    assert.equal(after["sub/f.txt"], "原件");
    assert.equal(after["file"], "原文件");
    assert.equal(after["empty/"], true);
    assert.equal(after["fresh/"], undefined);
    assert.deepEqual(
      Object.keys(after).filter(name => name.includes(".tmp")),
      []
    );
    assert.deepEqual((await post("/api/checkpoint/diff", key)).changes, []);
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("这一答动了忽略规则：那一刻忽略的文件露出来也不算新加的，退回不删", async () => {
  const cases = {
    "改了 .gitignore": root => write(root, ".gitignore", "*.log\n"),
    "删了 .gitignore": root => fs.rmSync(path.join(root, ".gitignore")),
    "清了 .git/info/exclude": root => write(root, ".git/info/exclude", ""),
    "删了子目录的 .gitignore": root => fs.rmSync(path.join(root, "sub/.gitignore"))
  };
  for (const [name, change] of Object.entries(cases)) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
      root = path.join(base, "work"),
      { post, close } = await serve(path.join(base, "检查点")),
      key = { root, conversation: "c1", answer: "m1" };
    try {
      write(root, ".gitignore", ".env\ndata/\n");
      write(root, ".git/info/exclude", "local.db\n");
      write(root, "sub/.gitignore", "*.bin\n");
      write(root, ".env", "KEY=1");
      write(root, "data/deep/train.csv", "1,2");
      write(root, "local.db", "库");
      write(root, "sub/w.bin", "权重");
      await post("/api/checkpoint/take", key);
      change(root);
      write(root, "new.txt", "真新加的");
      const { changes } = await post("/api/checkpoint/diff", key);
      assert.deepEqual(
        changes.map(c => c.path).filter(rel => /\.env|train\.csv|local\.db|w\.bin/.test(rel)),
        [],
        `${name}：确认窗不列它们`
      );
      const done = await restore(post, key);
      assert.deepEqual(done.failed, [], name);
      const after = tree(root);
      assert.equal(after[".env"], "KEY=1", name);
      assert.equal(after["data/deep/train.csv"], "1,2", name);
      assert.equal(after["local.db"], "库", name);
      assert.equal(after["sub/w.bin"], "权重", name);
      assert.equal(after["new.txt"], undefined, `${name}：真新加的照删`);
      assert.equal(after[".gitignore"], ".env\ndata/\n", `${name}：规则本身退回`);
    } finally {
      await close();
      fs.rmSync(base, { recursive: true, force: true });
    }
  }
});

// 不变量：随机改一通（增删改、改名、夹换文件、动忽略规则）再退回，
// 那一刻记下的字节不差；这一答没碰过的（连同被忽略的）原样还在；新加的（不算那一刻起就被忽略的）删去。
// 这一答新加、又被它新写的规则盖住的文件看不见，退回时留着（占了记下那件的路就报一笔「没能动」）：不伤数据，这里不造这种情形，
// 所以 docs/ 下不把文件换成夹——规则可能换成 docs/
test("不变量：随机改动后退回，记下的回原样、没碰的不动、新加的删去", async () => {
  const random = seed => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    { post, close } = await serve(path.join(base, "检查点"));
  try {
    for (let seed = 1; seed <= 40; seed++) {
      const roll = random(seed),
        pick = list => list[Math.floor(roll() * list.length)],
        chance = rate => roll() < rate,
        root = path.join(base, `work-${seed}`),
        key = { root, conversation: `c${seed}`, answer: "m1" },
        tag = `种子 ${seed}`;
      write(root, ".gitignore", "*.log\n.env\ndata/\n");
      write(root, ".git/info/exclude", "local.db\ndrafts/\n");
      write(root, "sub/.gitignore", "*.bin\n");
      const kept = [".env", "local.db", "run.log", "data/train.csv", "data/deep/a.csv", "drafts/d.md", "sub/w.bin", "sub/x.log"],
        tracked = ["a.txt", "b.txt", "src/c.js", "src/deep/d.js", "docs/e.md", "docs/f.md", "sub/g.txt"];
      for (const rel of [...kept, ...tracked]) write(root, rel, `原 ${rel} ${seed}`);
      const before = tree(root);
      await post("/api/checkpoint/take", key);
      // 被忽略的挑几件也动一动：动过的不再要求原样
      const touched = new Set(),
        added = [];
      for (const rel of kept)
        if (chance(0.2)) {
          touched.add(rel);
          if (chance(0.5)) write(root, rel, `改 ${rel}`);
          else fs.rmSync(path.join(root, rel));
        }
      const alive = new Set(tracked);
      const rounds = 3 + Math.floor(roll() * 12);
      for (let i = 0; i < rounds; i++) {
        const rel = alive.size ? pick([...alive]) : "",
          fresh = `new-${i}${pick(["", "/x", "/y/z"])}.txt`;
        switch (rel ? Math.floor(roll() * 5) : 0) {
          case 0:
            write(root, fresh, "新");
            added.push(fresh);
            break;
          case 1:
            write(root, rel, "改过");
            break;
          case 2:
            fs.rmSync(path.join(root, rel));
            alive.delete(rel);
            break;
          case 3:
            fs.renameSync(path.join(root, rel), path.join(root, `moved-${i}.txt`));
            alive.delete(rel);
            added.push(`moved-${i}.txt`);
            break;
          case 4:
            if (rel.startsWith("docs/")) break;
            fs.rmSync(path.join(root, rel));
            alive.delete(rel);
            write(root, `${rel}/inner.txt`, "文件换成了夹");
            added.push(`${rel}/inner.txt`);
            break;
        }
      }
      // 动忽略规则：放开、换掉、删去，也有把记下的文件盖住的（docs/ 退回时仍要回原样）
      const rules = pick([
        () => {},
        () => fs.rmSync(path.join(root, ".gitignore")),
        () => write(root, ".gitignore", "*.tmpx\n"),
        () => write(root, ".gitignore", "docs/\n"),
        () => write(root, ".git/info/exclude", ""),
        () => fs.rmSync(path.join(root, "sub/.gitignore"), { force: true })
      ]);
      rules();
      const done = await restore(post, key);
      assert.deepEqual(done.failed, [], tag);
      const after = tree(root);
      for (const rel of tracked) assert.equal(after[rel], before[rel], `${tag}：记下的 ${rel} 回原样`);
      for (const rel of [".gitignore", "sub/.gitignore"]) assert.equal(after[rel], before[rel], `${tag}：规则 ${rel} 回原样`);
      for (const rel of kept) if (!touched.has(rel)) assert.equal(after[rel], before[rel], `${tag}：没碰的 ${rel} 不动`);
      for (const rel of added) assert.equal(after[rel], undefined, `${tag}：新加的 ${rel} 删去`);
      fs.rmSync(root, { recursive: true, force: true });
    }
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("存储根在目录里头时不记它；目录不在、id 不对的报错", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    points = createCheckpoints({ home: () => path.join(base, ".yan", "检查点"), skip: () => [path.join(base, ".yan")] });
  const server = http.createServer((req, res) => points.routes[`POST ${req.url}`](req, res)).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const post = (route, body) =>
    fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: "POST", body: JSON.stringify(body) }).then(async r => ({
      status: r.status,
      ...(await r.json())
    }));
  try {
    write(base, "a.txt", "一");
    write(base, ".yan/对话/x.json", "{}");
    assert.equal((await post("/api/checkpoint/take", { root: base, conversation: "c1", answer: "m1" })).files, 1);
    write(base, ".yan/对话/y.json", "{}");
    assert.deepEqual((await post("/api/checkpoint/diff", { root: base, conversation: "c1", answer: "m1" })).changes, []);
    assert.equal((await post("/api/checkpoint/take", { root: path.join(base, "没有"), conversation: "c1", answer: "m1" })).status, 400);
    assert.equal((await post("/api/checkpoint/take", { root: base, conversation: "../x", answer: "" })).status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("工作目录就是存储根时：整棵都不记，不把检查点自己照进快照", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-self-")),
    root = path.join(base, "root"),
    points = createCheckpoints({ home: () => path.join(root, "检查点"), skip: () => [root] });
  const server = http.createServer((req, res) => points.routes[`POST ${req.url}`](req, res)).listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const post = (route, body) =>
    fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: "POST", body: JSON.stringify(body) }).then(async r => ({
      status: r.status,
      ...(await r.json())
    }));
  try {
    write(root, "配置.json", '{"apiKey":"sk"}');
    write(root, "对话/a.json", "{}");
    const took = await post("/api/checkpoint/take", { root, conversation: "c1", answer: "m1" });
    assert.equal(took.status, 200, JSON.stringify(took));
    assert.equal(took.files, 0, "存储根本身在跳过之列：浏览的起点就是它，整棵都不记");
    assert.deepEqual((await post("/api/checkpoint/diff", { root, conversation: "c1", answer: "m1" })).changes, []);
  } finally {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test(".gitignore：取反、只管目录、带 / 的从所在层算起、**", () => {
  const rules = ["*.log", "!keep.log", "build/", "/top.txt", "docs/**/*.tmp", "a?c"].map(line => ignoreRule(line, ""));
  assert.equal(ignored(rules, "x/y.log", false), true);
  assert.equal(ignored(rules, "x/keep.log", false), false);
  assert.equal(ignored(rules, "pkg/build", true), true);
  assert.equal(ignored(rules, "pkg/build", false), false, "末尾 / 只管目录");
  assert.equal(ignored(rules, "top.txt", false), true);
  assert.equal(ignored(rules, "sub/top.txt", false), false, "开头 / 只认这一层");
  assert.equal(ignored(rules, "docs/a/b/c.tmp", false), true);
  assert.equal(ignored(rules, "abc", false), true);
  for (const [pattern, yes, no] of [
    ["src/**.js", "src/x.js", "src/deep/x.js"],
    ["src/a**/b", "src/ab/b", "src/a/deep/b"],
    ["a**b", "x/ab", "a/deep/b"],
    ["src/***/b", "src/deep/a/b", "src/deep/a/b.txt"],
    ["src/**/b", "src/b", "src/deep/a/b.txt"],
    ["src/**", "src/deep/a/b", "src-other/deep/a/b"]
  ]) {
    const one = [ignoreRule(pattern, "")];
    assert.equal(ignored(one, yes, false), true, pattern);
    assert.equal(ignored(one, no, false), false, pattern);
  }
  // 下层 .gitignore 的规则从它所在的那一层算起
  const nested = [ignoreRule("/only.txt", "sub")];
  assert.equal(ignored(nested, "sub/only.txt", false), true);
  assert.equal(ignored(nested, "only.txt", false), false);
});

test("忽略规则在 Windows / macOS 默认口径下不区分大小写", { skip: !["win32", "darwin"].includes(process.platform) }, () => {
  const dirRules = [ignoreRule("Build/", "")];
  assert.equal(ignored(dirRules, "build", true), true);
  assert.equal(ignored(dirRules, "build", false), false, "末尾 / 仍只管目录");
  const fileRules = [ignoreRule("*.TMP", ""), ignoreRule("/Dist/*.JS", "")];
  assert.equal(ignored(fileRules, "a.tmp", false), true);
  assert.equal(ignored(fileRules, "b.TMP", false), true);
  assert.equal(ignored(fileRules, "dist/x.js", false), true);
  assert.equal(ignored(fileRules, "other/x.js", false), false);
  assert.equal(ignored([ignoreRule("*.TMP", "", true)], "a.tmp", false), true, "旧册同样按平台大小写口径");
});

test("忽略规则的字符类按 Git 通配语法匹配", () => {
  for (const [pattern, match, noMatch] of [
    ["[z-a]", "z", "a"],
    ["[a-c]", "b", "z"],
    ["[a-b-c]", "-", "d"],
    [String.raw`report[a\-0].log`, "report-.log", "report9.log"],
    [String.raw`[a-\c]`, "b", "-"],
    [String.raw`[a\]]`, "]", "["],
    ["[]a]", "]", "b"],
    ["[!z-a]", "a", "z"],
    ["[^a-c]", "z", "b"],
    ["[A[:digit:]]", "8", "b"],
    ["[é][é]", "é", "à"],
    ["?é", "aé", "好é"],
    ["a[!x]b/c", "ayb/c", "a/b/c"],
    ["a[.-0]b/c", "a0b/c", "a/b/c"]
  ]) {
    const rules = [ignoreRule(pattern, "")];
    assert.equal(ignored(rules, match, false), true, `${pattern} → ${match}`);
    assert.equal(ignored(rules, noMatch, false), false, `${pattern} → ${noMatch}`);
  }
  const nested = [ignoreRule("/[z-a].log", "资料")];
  assert.equal(ignored(nested, "资料/z.log", false), true);
  assert.equal(ignored(nested, "资料/下层/z.log", false), false);
  assert.equal(ignoreRule("[unterminated", ""), null);
  assert.equal(ignoreRule("[[:unknown:]]", ""), null);
});

test("检查点拍摄、对照、退回都不碰被字符类规则忽略的文件", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" },
    ignoredFiles = ["z.log", "资料/report-.log", "7.tmp"],
    newIgnored = ["later/z.log", "资料/later/report-.log", "later/8.tmp"];
  try {
    write(root, ".gitignore", "[z-a].log\n[unterminated\n");
    write(root, "资料/.gitignore", String.raw`report[a\-0].log` + "\n");
    write(root, ".git/info/exclude", "[[:digit:]].tmp\n");
    write(root, "a.log", "普通文件原件");
    for (const file of ignoredFiles) write(root, file, "忽略原件");
    const took = await post("/api/checkpoint/take", key);
    assert.equal(took.status, 200, JSON.stringify(took));
    assert.equal(took.files, 3, "只拍两份 .gitignore 和一件普通文件");

    write(root, "a.log", "普通文件改过");
    write(root, "later/a.log", "普通文件新增");
    for (const file of ignoredFiles) write(root, file, "忽略文件改过");
    for (const file of newIgnored) write(root, file, "忽略文件新增");
    const diff = await post("/api/checkpoint/diff", key);
    assert.equal(diff.status, 200, JSON.stringify(diff));
    assert.deepEqual(
      diff.changes.map(c => `${c.kind} ${c.path}`),
      ["changed a.log", "added later/a.log"]
    );
    const done = await restore(post, key);
    assert.deepEqual([done.status, done.restored, done.removed, done.failed], [200, 1, 1, []]);
    assert.equal(fs.readFileSync(path.join(root, "a.log"), "utf8"), "普通文件原件");
    assert.equal(fs.existsSync(path.join(root, "later/a.log")), false);
    for (const file of ignoredFiles) assert.equal(fs.readFileSync(path.join(root, file), "utf8"), "忽略文件改过");
    for (const file of newIgnored) assert.equal(fs.readFileSync(path.join(root, file), "utf8"), "忽略文件新增");
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test(
  "大小写不同的忽略路径在 Windows / macOS 上不进快照、也不被退回改动",
  { skip: !["win32", "darwin"].includes(process.platform) },
  async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-ignorecase-")),
      root = path.join(base, "work"),
      { post, close } = await serve(path.join(base, "检查点")),
      key = { root, conversation: "c1", answer: "m1" };
    try {
      write(root, ".gitignore", "Build/\n*.TMP\n");
      write(root, "build/x.txt", "产物");
      write(root, "a.tmp", "临时");
      assert.equal((await post("/api/checkpoint/take", key)).files, 1, "只拍 .gitignore 本身");
      write(root, "build/x.txt", "产物改过");
      write(root, "a.tmp", "临时改过");
      write(root, "later/b.tmp", "新建产物");
      assert.deepEqual((await post("/api/checkpoint/diff", key)).changes, []);
      const done = await restore(post, key);
      assert.deepEqual([done.restored, done.removed, done.failed], [0, 0, []]);
      assert.equal(fs.readFileSync(path.join(root, "build/x.txt"), "utf8"), "产物改过");
      assert.equal(fs.readFileSync(path.join(root, "a.tmp"), "utf8"), "临时改过");
      assert.equal(fs.readFileSync(path.join(root, "later/b.tmp"), "utf8"), "新建产物");
    } finally {
      await close();
      fs.rmSync(base, { recursive: true, force: true });
    }
  }
);

test("同大小且 mtime 被恢复的编辑仍应被检查点发现", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" };
  try {
    write(root, "a.txt", "before");
    const first = await post("/api/checkpoint/take", key);
    assert.equal(first.status, 200);
    const file = path.join(root, "a.txt"),
      original = fs.statSync(file);
    write(root, "a.txt", "AFTER!");
    fs.utimesSync(file, original.atime, original.mtime);
    const diff = await post("/api/checkpoint/diff", key);
    assert.deepEqual(
      diff.changes.map(item => item.kind + " " + item.path),
      ["changed a.txt"]
    );
    const restored = await restore(post, key);
    assert.equal(restored.restored, 1);
    assert.equal(fs.readFileSync(file, "utf8"), "before");
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("对照时现存文件读失败：标记未知，不误判修改或在恢复时覆盖", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" };
  write(root, "a.txt", "before");
  const original = fs.promises.stat;
  try {
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    write(root, "a.txt", "after!");
    fs.promises.stat = async (...args) => {
      if (String(args[0]) === path.join(root, "a.txt")) throw Object.assign(Error("locked"), { code: "EACCES" });
      return original(...args);
    };
    assert.deepEqual((await post("/api/checkpoint/diff", key)).changes, []);
    const result = await restore(post, key);
    assert.deepEqual([result.restored, result.removed, result.failed], [0, 0, []]);
    assert.equal(fs.readFileSync(path.join(root, "a.txt"), "utf8"), "after!");
  } finally {
    fs.promises.stat = original;
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("回收时有存活的册或目录对象读不出：保留对象，修好后仍能恢复", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    home = path.join(base, "检查点"),
    { post, points, close } = await serve(home),
    key = { root, conversation: "keep", answer: "m1" };
  try {
    write(root, "a.txt", "first");
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    const store = path.join(home, fs.readdirSync(home)[0]),
      book = path.join(store, "册", "keep~m1.json"),
      savedBook = fs.readFileSync(book),
      hash = JSON.parse(savedBook.toString()).tree,
      object = path.join(store, "对象", hash.slice(0, 2), hash.slice(2)),
      savedObject = fs.readFileSync(object);
    write(root, "a.txt", "second");
    assert.equal((await post("/api/checkpoint/take", { root, conversation: "drop1", answer: "m2" })).status, 200);
    fs.writeFileSync(book, "{");
    await points.dropConversation("drop1");
    fs.writeFileSync(book, savedBook);
    assert.ok(fs.existsSync(object), "读不出仍存活的册时不得回收");
    assert.equal((await post("/api/checkpoint/take", { root, conversation: "drop2", answer: "m3" })).status, 200);
    fs.writeFileSync(object, "{");
    await points.dropConversation("drop2");
    fs.writeFileSync(object, savedObject);
    const done = await restore(post, key);
    assert.deepEqual(done.failed, []);
    assert.equal(fs.readFileSync(path.join(root, "a.txt"), "utf8"), "first");
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("回收：目录对象被换成合法的空目录，修回原件后仍能恢复文件", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    home = path.join(base, "检查点"),
    { post, points, close } = await serve(home),
    key = { root, conversation: "keep", answer: "m1" };
  try {
    write(root, "a.txt", "first");
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    const store = path.join(home, fs.readdirSync(home)[0]),
      { tree: hash } = JSON.parse(fs.readFileSync(path.join(store, "册", "keep~m1.json"), "utf8")),
      object = path.join(store, "对象", hash.slice(0, 2), hash.slice(2)),
      saved = fs.readFileSync(object);
    assert.equal(createHash("sha1").update(saved).digest("hex"), hash);
    write(root, "a.txt", "second");
    assert.equal((await post("/api/checkpoint/take", { root, conversation: "drop", answer: "m2" })).status, 200);

    fs.writeFileSync(object, "[]");
    await points.dropConversation("drop");
    assert.equal(fs.existsSync(path.join(store, "册", "drop~m2.json")), false);
    fs.writeFileSync(object, saved);

    const done = await restore(post, key);
    assert.deepEqual([done.status, done.restored, done.failed], [200, 1, []]);
    assert.equal(fs.readFileSync(path.join(root, "a.txt"), "utf8"), "first");
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("回收：普通文件与目录对象内容相同，仍遍历该目录的子对象", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    home = path.join(base, "检查点"),
    { post, points, close } = await serve(home),
    key = { root, conversation: "keep", answer: "m1" };
  try {
    const content = "child",
      hash = createHash("sha1").update(content).digest("hex");
    write(root, "z/child.txt", content);
    write(root, "a.json", JSON.stringify([["f", "child.txt", hash, content.length]]));
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    write(root, "z/child.txt", "new");
    assert.equal((await post("/api/checkpoint/take", { root, conversation: "drop", answer: "m2" })).status, 200);
    await points.dropConversation("drop");
    const done = await restore(post, key);
    assert.deepEqual(done.failed, []);
    assert.equal(fs.readFileSync(path.join(root, "z/child.txt"), "utf8"), content);
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("损坏的检查点文件对象不会覆盖正常文件", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    home = path.join(base, "检查点"),
    { post, close } = await serve(home),
    key = { root, conversation: "c1", answer: "m1" };
  try {
    write(root, "a.txt", "original");
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    const hash = createHash("sha1").update("original").digest("hex");
    const code = fs.readdirSync(home)[0];
    fs.writeFileSync(path.join(home, code, "对象", hash.slice(0, 2), hash.slice(2)), "corrupt");
    write(root, "a.txt", "current");
    write(root, "new.txt", "new");
    const done = await restore(post, key);
    assert.equal(done.restored, 0);
    assert.equal(done.removed, 0);
    assert.equal(fs.readFileSync(path.join(root, "new.txt"), "utf8"), "new");
    assert.equal(done.failed.length, 1);
    assert.equal(fs.readFileSync(path.join(root, "a.txt"), "utf8"), "current");
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
test("POSIX 模式单独改变也能退回，可执行权限不会丢", { skip: process.platform === "win32" }, async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" },
    file = path.join(root, "a.sh");
  try {
    write(root, "a.sh", "original");
    fs.chmodSync(file, 0o755);
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    fs.chmodSync(file, 0o644);
    assert.equal((await post("/api/checkpoint/diff", key)).changes.length, 1);
    assert.deepEqual((await restore(post, key)).failed, []);
    assert.equal(fs.statSync(file).mode & 0o777, 0o755);
    fs.unlinkSync(file);
    assert.deepEqual((await restore(post, key)).failed, []);
    assert.equal(fs.statSync(file).mode & 0o777, 0o755);
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("检查点对照：路径前缀相似的兄弟夹不会被认成祖先", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" };
  try {
    write(root, "foobar/child/a.txt", "old");
    fs.mkdirSync(path.join(root, "foo"));
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    fs.rmdirSync(path.join(root, "foo"));
    fs.mkdirSync(path.join(root, "bar"));
    write(root, "barista/child/b.txt", "new");
    const { changes } = await post("/api/checkpoint/diff", key);
    assert.deepEqual(
      changes.map(c => `${c.kind} ${c.path}`),
      ["added bar/", "added barista/child/b.txt", "removed foo/"]
    );
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("拍摄后新增忽略规则挡住已拍路径：退回按现件内容核对，确认后再改不覆盖，真缺件仍补回", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" };
  try {
    write(root, "a.txt", "A");
    write(root, "dir/b.txt", "B");
    write(root, "gone.txt", "留");
    write(root, "quiet.txt", "静");
    write(root, ".gitignore", "quiet.txt\n");
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    // 这一答之后：已拍的两件改了内容，又被新写的忽略规则挡住；一件真删了；拍摄时就忽略的不列
    write(root, "a.txt", "B!");
    write(root, "dir/b.txt", "B!");
    fs.rmSync(path.join(root, "gone.txt"));
    write(root, "quiet.txt", "静改");
    write(root, ".gitignore", "quiet.txt\na.txt\ndir/\ngone.txt\n");
    const first = await post("/api/checkpoint/diff", key);
    assert.deepEqual(
      first.changes.map(c => `${c.kind} ${c.path}`),
      ["changed .gitignore", "changed a.txt", "changed dir/b.txt", "removed gone.txt"],
      "被规则挡住的已拍路径仍要查明现件；拍摄时就忽略的不列"
    );
    write(root, "a.txt", "CCC");
    assert.equal(
      (await post("/api/checkpoint/restore", { ...key, version: first.version })).status,
      400,
      "清单之后被挡住的文件又改了，不得照旧清单覆盖"
    );
    assert.equal(fs.readFileSync(path.join(root, "a.txt"), "utf8"), "CCC");
    const done = await restore(post, key);
    assert.deepEqual([done.restored, done.removed, done.failed], [4, 0, []]);
    assert.equal(fs.readFileSync(path.join(root, "a.txt"), "utf8"), "A");
    assert.equal(fs.readFileSync(path.join(root, "dir/b.txt"), "utf8"), "B");
    assert.equal(fs.readFileSync(path.join(root, "gone.txt"), "utf8"), "留", "真缺件仍补回");
    assert.equal(fs.readFileSync(path.join(root, "quiet.txt"), "utf8"), "静改", "拍摄时就忽略的不动");
    assert.deepEqual((await post("/api/checkpoint/diff", key)).changes, []);
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("被忽略的夹里那件成了链接：不算现件，也不当作这一答新建的夹删掉", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    outside = path.join(base, "外面"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" };
  try {
    write(root, "vendor/a.txt", "内");
    write(root, ".gitignore", "quiet.txt\n");
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    // 这一答之后：a.txt 换成指向外面空夹的链接，整个 vendor/ 又被新写的规则挡住
    fs.rmSync(path.join(root, "vendor/a.txt"));
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(root, "vendor/a.txt"), "junction");
    write(root, ".gitignore", "quiet.txt\nvendor/\n");
    const first = await post("/api/checkpoint/diff", key);
    assert.deepEqual(
      first.changes.map(c => `${c.kind} ${c.path}`),
      ["changed .gitignore", "removed vendor/a.txt"],
      "链接不算现件：不跟着读目标，也不能当成这一答新建的空夹"
    );
    const done = await restore(post, key);
    assert.deepEqual([done.restored, done.removed, done.failed], [2, 0, []]);
    assert.equal(fs.lstatSync(path.join(root, "vendor/a.txt")).isSymbolicLink(), false);
    assert.equal(fs.readFileSync(path.join(root, "vendor/a.txt"), "utf8"), "内");
    assert.deepEqual(fs.readdirSync(outside), [], "链接目标一个字节不动");
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("退回：确认之后文件清单或内容变化则不动任何文件", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" };
  try {
    write(root, "a.txt", "original");
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    write(root, "a.txt", "current");
    const first = await post("/api/checkpoint/diff", key);
    assert.equal(typeof first.version, "string");
    write(root, "new.txt", "new");
    assert.equal((await post("/api/checkpoint/restore", { ...key, version: first.version })).status, 400);
    assert.equal(fs.readFileSync(path.join(root, "new.txt"), "utf8"), "new");
    const second = await post("/api/checkpoint/diff", key);
    write(root, "a.txt", "later");
    assert.equal((await post("/api/checkpoint/restore", { ...key, version: second.version })).status, 400);
    assert.equal(fs.readFileSync(path.join(root, "a.txt"), "utf8"), "later");
    assert.equal((await post("/api/checkpoint/restore", key)).status, 400);
    assert.deepEqual((await restore(post, key)).failed, []);
    assert.equal(fs.readFileSync(path.join(root, "a.txt"), "utf8"), "original");
    assert.equal(fs.existsSync(path.join(root, "new.txt")), false);
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// 报告 05：版本比对之后才开始预验对象、写临时件；这一段空当里目标又被改过，旧清单照样覆盖。
test("退回：临时件备好、原件还没让位时又被改过，停在这一件上不覆盖", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" },
    original = fs.createWriteStream;
  try {
    write(root, "a.txt", "A");
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    write(root, "a.txt", "B");
    let injected = false;
    fs.createWriteStream = (file, ...rest) => {
      if (!injected && String(file).includes(".yan-restore-")) {
        injected = true;
        // 就在写临时件这一刻，别处把目标改成了 CCC
        fs.writeFileSync(path.join(root, "a.txt"), "CCC");
      }
      return original(file, ...rest);
    };
    const done = await restore(post, key);
    assert.equal(done.status, 200, JSON.stringify(done));
    assert.equal(injected, true);
    assert.equal(done.restored, 0);
    assert.match(done.failed.join("；"), /又改过/);
    assert.equal(fs.readFileSync(path.join(root, "a.txt"), "utf8"), "CCC");
  } finally {
    fs.createWriteStream = original;
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("退回：待删的新增件确认之后又被写过，不删", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" },
    target = path.join(root, "new.txt"),
    original = fs.lstatSync;
  try {
    write(root, "a.txt", "A");
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    write(root, "new.txt", "新");
    let injected = false;
    fs.lstatSync = (file, ...rest) => {
      if (!injected && String(file) === target) {
        injected = true;
        // 删它之前的一刻，别处又往这一件里写了字
        fs.writeFileSync(target, "CCC");
      }
      return original(file, ...rest);
    };
    const done = await restore(post, key);
    assert.equal(done.status, 200, JSON.stringify(done));
    assert.equal(injected, true);
    assert.equal(done.removed, 0);
    assert.match(done.failed.join("；"), /又改过/);
    assert.equal(fs.readFileSync(target, "utf8"), "CCC");
  } finally {
    fs.lstatSync = original;
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// 报告 05 续：对照时「那时没有」不等于「此刻仍没有」。真缺件在确认之后被别人建了出来，
// 补回旧件就会盖掉人家刚写的那份；这一件要停下来，不许照「那一刻没有」一路放行。
test("退回：真缺件在确认之后被新建，补回不覆盖新内容", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" },
    target = path.join(root, "a.txt"),
    original = fs.createWriteStream;
  try {
    write(root, "a.txt", "A");
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    fs.rmSync(target);
    let injected = false;
    fs.createWriteStream = (file, ...rest) => {
      if (!injected && String(file).includes(".yan-restore-")) {
        injected = true;
        // 临时件刚备好，别处在这里建了一份新内容
        fs.writeFileSync(target, "B");
      }
      return original(file, ...rest);
    };
    const done = await restore(post, key);
    assert.equal(done.status, 200, JSON.stringify(done));
    assert.equal(injected, true);
    assert.equal(done.restored, 0);
    assert.match(done.failed.join("；"), /又改过/);
    assert.equal(fs.readFileSync(target, "utf8"), "B");
  } finally {
    fs.createWriteStream = original;
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// 同一件没被改过时，重跑同一回要照旧补回（自己刚补回的那份不算「别人动过」）
test("退回：真缺件由上一回补回后重跑，仍过得去", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    { post, close } = await serve(path.join(base, "检查点")),
    key = { root, conversation: "c1", answer: "m1" };
  try {
    write(root, "a.txt", "A");
    assert.equal((await post("/api/checkpoint/take", key)).status, 200);
    fs.rmSync(path.join(root, "a.txt"));
    const first = await restore(post, key);
    assert.equal(first.restored, 1, JSON.stringify(first));
    assert.equal(fs.readFileSync(path.join(root, "a.txt"), "utf8"), "A");
    // 再原样跑一遍：盘上已是检查点里的那份，不该被当成「确认之后又改过」
    fs.rmSync(path.join(root, "a.txt"));
    const again = await restore(post, key);
    assert.equal(again.failed.length, 0, JSON.stringify(again));
    assert.equal(fs.readFileSync(path.join(root, "a.txt"), "utf8"), "A");
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// 复审：册的键由「字面路径」改成「真实路径」，旧版按字面路径记下的册不能就此失联。
// 同一处经目录联接换一种写法进来时，新的那一本里找不到，就回旧的那一本找：
// 只读、不搬、不合并、也不删——旧册连同它的对象都还在原处，退回照样能用
test("旧版按字面路径记的册，换了口径之后仍读得到", async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    real = path.join(base, "真处"),
    link = path.join(base, "别名"),
    home = path.join(base, "检查点");
  fs.mkdirSync(real);
  try {
    fs.symlinkSync(real, link, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    fs.rmSync(base, { recursive: true, force: true });
    return t.skip(`本机建不了目录联接：${error.code}`);
  }
  const codeOf = dir =>
    createHash("sha1")
      .update(process.platform === "win32" ? dir.toLowerCase() : dir)
      .digest("hex")
      .slice(0, 12);
  let first = null,
    second = null;
  try {
    first = await serve(home);
    write(real, "a.txt", "A");
    // 按真实路径拍一张：写进「真实路径」那一本
    assert.equal((await first.post("/api/checkpoint/take", { root: real, conversation: "c1", answer: "m1" })).status, 200);
    const [created] = fs.readdirSync(home);
    // 把这一本改成旧口径的名字：旧版是按用户写下的那串字面路径分册的
    fs.renameSync(path.join(home, created), path.join(home, codeOf(path.resolve(link))));
    await first.close();
    first = null;
    // 换成经别名进来的路：新的那一本里没有这张册，要回旧的那一本找到它
    second = await serve(home);
    const key = { root: link, conversation: "c1", answer: "m1" };
    const diff = await second.post("/api/checkpoint/diff", key);
    assert.equal(diff.status, 200, JSON.stringify(diff));
    fs.rmSync(path.join(real, "a.txt"));
    const done = await restore(second.post, key);
    assert.equal(done.status, 200, JSON.stringify(done));
    assert.equal(done.restored, 1, JSON.stringify(done));
    assert.equal(fs.readFileSync(path.join(real, "a.txt"), "utf8"), "A");
    // 旧册只是被读到：它连同对象仍留在原处，没有搬也没有合并
    assert.equal(fs.existsSync(path.join(home, codeOf(path.resolve(link)))), true);
  } finally {
    // 断言没过也要把两个服务收掉，否则跑测会挂在没关的监听上
    await first?.close();
    await second?.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("checkpoint globstars keep nested source files tracked without changing legacy restores", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "yan-point-")),
    root = path.join(base, "work"),
    home = path.join(base, "points"),
    { post, close } = await serve(home);
  const key = { root, conversation: "c1", answer: "m1" },
    legacy = { ...key, answer: "m2" };
  try {
    write(root, ".gitignore", "src/**.js\n");
    write(root, "src/deep/keep.txt", "fixture");
    assert.equal((await post("/api/checkpoint/take", legacy)).status, 200);
    const page = path.join(home, fs.readdirSync(home)[0], "册", "c1~m2.json");
    const old = JSON.parse(fs.readFileSync(page, "utf8"));
    delete old.globstar;
    fs.writeFileSync(page, JSON.stringify(old));

    write(root, "src/deep/nested.js", "original");
    assert.deepEqual((await post("/api/checkpoint/diff", legacy)).changes, []);
    assert.equal((await post("/api/checkpoint/take", key)).files, 3);
    write(root, "src/shallow.js", "ignored");
    write(root, "src/deep/nested.js", "changed");
    const result = await restore(post, key);
    assert.deepEqual([result.status, result.restored, result.removed], [200, 1, 0]);
    assert.equal(fs.readFileSync(path.join(root, "src/deep/nested.js"), "utf8"), "original");
    assert.equal(fs.readFileSync(path.join(root, "src/shallow.js"), "utf8"), "ignored");
  } finally {
    await close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});
