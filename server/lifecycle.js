// 言 · 便携桥接的空闲退出：普通 HTTP 与总线使用同一份在途请求计数。
"use strict";
const { onResponseSettled } = require("./http.js");

module.exports = function createIdleTracker(now = Date.now, grace = 30000) {
  let active = 0,
    last = now();
  const touch = () => (last = now());
  return {
    touch,
    track(res) {
      active++;
      touch();
      onResponseSettled(res, () => {
        active--;
        touch();
      });
    },
    idle: () => active === 0 && now() - last >= grace
  };
};
