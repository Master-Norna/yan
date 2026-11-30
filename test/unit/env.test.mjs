// 沙箱环境的注入：环境备好了才接；PATH 照原来的键名（Windows 上常写作 Path）往前接，不另起一个；pip、uv、npm 都指向环境
import { test } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const createEnv = createRequire(import.meta.url)("../../server/env/index.js");
const home = mkdtempSync(path.join(tmpdir(), "yan-env-"));
const env = createEnv({ sendJson() {}, readJson: async () => ({}), envHome: () => home });

// macOS 上 apply 不接环境包，改探系统工具（见 env-system.test.mjs）；这几条照 Windows 的 Path 写法测
const WIN_ONLY = { skip: process.platform !== "win32" && "环境包只备 Windows 版" };
test("环境没备好：原样返回", WIN_ONLY, () => {
  const base = { Path: "C:\\Windows" };
  assert.equal(env.apply(base), base);
});
// 环境工具包只备 Windows 版（macOS 上点准备是探系统工具），这条照 Windows 的 Path 写法测
test("环境备好了：接在原来的 Path 前面，不另起 PATH；pip、uv、npm 指向环境", WIN_ONLY, () => {
  writeFileSync(
    path.join(home, "已备.json"),
    JSON.stringify({ python: "Python 3.12", packs: ["python"], pip: [], npm: [], mirror: "china" })
  );
  const out = env.apply({ Path: "C:\\Windows", HOME: "x" });
  assert.equal(out.PATH, undefined);
  const parts = out.Path.split(path.delimiter);
  assert.deepEqual(parts.slice(0, 3), [path.join(home, "bin"), path.join(home, "py", "Scripts"), path.join(home, "node")]);
  assert.equal(parts.at(-1), "C:\\Windows");
  assert.equal(out.VIRTUAL_ENV, path.join(home, "py"));
  assert.match(out.PIP_INDEX_URL, /tuna/);
  assert.equal(out.npm_config_prefix, path.join(home, "node"));
  assert.equal(out.UV_PYTHON_INSTALL_DIR, path.join(home, "python"));
  assert.equal(out.HOME, "x");
  assert.equal(out.UV_PYTHON_BIN_DIR, path.join(home, "bin"));
  assert.equal(out.UV_PYTHON_INSTALL_REGISTRY, "0");
});
test("装了的工具链：PATH 接上它的几处，另设它的环境变量；没装的不接", WIN_ONLY, () => {
  writeFileSync(
    path.join(home, "已备.json"),
    JSON.stringify({ python: "Python 3.12", packs: ["python", "go"], pip: [], npm: [], mirror: "china" })
  );
  const out = env.apply({ Path: "C:\\Windows" });
  const parts = out.Path.split(path.delimiter);
  assert.ok(parts.includes(path.join(home, "go", "bin")));
  assert.ok(!parts.includes(path.join(home, "java", "bin")));
  assert.equal(out.GOROOT, path.join(home, "go"));
  assert.match(out.GOPROXY, /goproxy\.cn/);
  assert.equal(out.JAVA_HOME, undefined);
  rmSync(home, { recursive: true, force: true });
});

test("环境变更中断：旧清单不得继续注入，重启后仍识别待修", WIN_ONLY, () => {
  const root = mkdtempSync(path.join(tmpdir(), "yan-env-repair-"));
  try {
    writeFileSync(path.join(root, "已备.json"), JSON.stringify({ packs: ["python"], pip: [], npm: [], mirror: "china" }));
    writeFileSync(path.join(root, "待修.json"), JSON.stringify({ packs: ["python", "go"], pip: [], npm: [] }));
    // 让 toolPath 在修前真能取到入口，断言才不是空过。
    fs.mkdirSync(path.join(root, "bin"));
    writeFileSync(path.join(root, "ffmpeg.exe"), "");
    writeFileSync(path.join(root, "bin", "ffmpeg.cmd"), '@"' + path.join(root, "ffmpeg.exe") + '"');
    const base = { Path: "C:\\Windows" };
    const reopened = createEnv({ envHome: () => root });
    assert.equal(reopened.apply(base), base);
    assert.equal(reopened.toolPath("ffmpeg"), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
