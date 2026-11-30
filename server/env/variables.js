// 言 · Windows 的变量名不分大小写；覆盖安装落点时旧拼法也要删掉。
// 仅清除会改变解释器、安装目录或镜像的宿主变量，不动 PATH 之外的一般系统配置、代理与凭据。
"use strict";

const HOST_ROUTING = new Set([
  "PYTHONHOME",
  "PYTHONPATH",
  "PIP_TARGET",
  "PIP_PREFIX",
  "PIP_USER",
  "UV_PYTHON",
  "UV_SYSTEM_PYTHON",
  "UV_PROJECT_ENVIRONMENT",
  "UV_PYTHON_INSTALL_MIRROR",
  "UV_PYTHON_DOWNLOADS"
]);

/** @param {NodeJS.ProcessEnv} base @param {NodeJS.ProcessEnv} overrides */
function managedEnv(base, overrides) {
  const replaced = new Set(Object.keys(overrides).map(key => key.toUpperCase()));
  return {
    ...Object.fromEntries(Object.entries(base).filter(([key]) => !replaced.has(key.toUpperCase()) && !HOST_ROUTING.has(key.toUpperCase()))),
    ...overrides
  };
}

module.exports = { managedEnv };
