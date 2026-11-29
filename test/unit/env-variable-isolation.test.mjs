import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { managedEnv } = createRequire(import.meta.url)("../../server/env/variables.js");

test("Windows 托管环境覆盖同名变量，清除宿主安装落点，保留代理与其他系统变量", () => {
  assert.deepEqual(
    managedEnv(
      { Path: "old", PATH: "duplicate", PYTHONHOME: "host", pip_target: "host", NPM_CONFIG_PREFIX: "host", HTTPS_PROXY: "proxy" },
      { Path: "managed", npm_config_prefix: "managed" }
    ),
    { HTTPS_PROXY: "proxy", Path: "managed", npm_config_prefix: "managed" }
  );
});
