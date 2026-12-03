// YAN_DEBUG=1 时，把「读不到就当没有」这类被吞掉的错误打到控制台；平常静默，免得正常缺文件也刷屏。
"use strict";

function debugOn() {
  return /^(1|true|yes)$/i.test(String(process.env.YAN_DEBUG || ""));
}

/** @param {string} scope @param {any} error */
function debugWarn(scope, error) {
  if (!debugOn()) return;
  const text = error?.stack || error?.message || String(error);
  console.warn(`⚠ ${scope}：${text}`);
}

module.exports = { debugOn, debugWarn };
