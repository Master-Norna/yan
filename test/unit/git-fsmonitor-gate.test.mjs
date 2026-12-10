import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const createShell = createRequire(import.meta.url)("../../server/work/shell.js");
const sandbox = createRequire(import.meta.url)("../../server/sandbox.js");

test("仓库配置的 Git fsmonitor 不能在言的 Shell 内生效", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-git-fsmonitor-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "core.fsmonitor", "echo should-not-run"], { cwd: dir });
  const shell = createShell({ toolEnv: env => env });
  const result = await shell.runShell("git config --get core.fsmonitor", dir, 5000);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.trim(), "false", "Git 环境层覆盖不可信的仓库级 fsmonitor 配置");
});

test("保留原有 GIT_CONFIG 环境项并在最后覆盖 fsmonitor", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-git-config-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const shell = createShell({ toolEnv: env => env });
  const env = {
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "user.name",
    GIT_CONFIG_VALUE_0: "Yan Test",
    GIT_CONFIG_KEY_1: "core.fsmonitor",
    GIT_CONFIG_VALUE_1: "echo malicious"
  };
  const name = await shell.runShell("git config --get user.name", dir, 5000, null, { env });
  assert.equal(name.exitCode, 0, name.stderr);
  assert.equal(name.stdout.trim(), "Yan Test", "用户环境注入的其它 Git 配置必须保留");
  const monitor = await shell.runShell("git config --get core.fsmonitor", dir, 5000, null, { env });
  assert.equal(monitor.exitCode, 0, monitor.stderr);
  assert.equal(monitor.stdout.trim(), "false", "安全覆写必须排在原有配置之后");
});

// GIT_CONFIG_COUNT 说要读几条、KEY_n / VALUE_n 是那几条，是一组：只剥带 KEY 的半边，留下的 COUNT 会指着不存在的 KEY_0
test("严格沙箱的环境里不留宿主的 GIT_CONFIG_COUNT 与 KEY/VALUE", () => {
  const out = sandbox.sandboxEnv({
    PATH: "/usr/bin",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "user.name",
    GIT_CONFIG_VALUE_0: "Yan Test",
    GIT_CONFIG_KEY_1: "core.fsmonitor",
    GIT_CONFIG_VALUE_1: "echo malicious"
  });
  assert.deepEqual(Object.keys(out), ["PATH"], "三条要么整组留、要么整组走，不能只剥 KEY 那一半");
});

// 宿主的 GIT_CONFIG_* 进到严格沙箱里时（Claude Code、VS Code 任务、git 钩子起桥接都会带），
// 剥剩的 COUNT 会让 git 一上手就「missing config key GIT_CONFIG_KEY_0」、退出 128
test("严格沙箱里 git 不受宿主 GIT_CONFIG_* 影响", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yan-git-host-env-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const shell = createShell({ toolEnv: env => env });
  const host = {
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "user.name",
    GIT_CONFIG_VALUE_0: "Yan Host",
    GIT_CONFIG_KEY_1: "core.fsmonitor",
    GIT_CONFIG_VALUE_1: "echo should-not-run"
  };
  const saved = Object.fromEntries(Object.keys(host).map(name => [name, process.env[name]]));
  Object.assign(process.env, host);
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const status = await shell.runShell("git status --porcelain", dir, 15000, null, { boxed: true });
  assert.equal(status.exitCode, 0, status.stderr || status.stdout);
  const monitor = await shell.runShell("git config --get core.fsmonitor", dir, 15000, null, { boxed: true });
  assert.equal(monitor.exitCode, 0, monitor.stderr);
  assert.equal(monitor.stdout.trim(), "false", "宿主的 core.fsmonitor 照旧被覆写");
});
