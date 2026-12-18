// 页面代码的单元测试夹具：按桥接清单拼接源码（不执行自动启动），在 Node 里导出测试指定的函数与常量。
// window / document / localStorage 等由桩代替，可测页面逻辑和事件入口；真实浏览器的排版与交互另见 test/run.mjs。
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

// 与页面同一份清单（server/build.js 的 scriptParts，含子目录），只去掉启动那段
const { scriptParts } = createRequire(import.meta.url)("../../server/build.js");
const body = scriptParts()
  .filter(file => path.basename(file) !== "99-start.js")
  .map(file => readFileSync(file, "utf8"))
  .join("\n");
// 工具说明（prompts/tools.js）里带着各工具的参数表：toolSpec 从这里取 schema，不加载的话
// 别名归位（contents → content、old_string → old）与类型理顺都不发生，断言的就不是页面真会做的事
const required = createRequire(import.meta.url);
const promptTools = readFileSync(required.resolve("../../prompts/tools.js"), "utf8");

const noop = () => {};
// 每个页面闭包一份内存 sessionStorage：传同一份给两次 load 即同一个标签页（刷新），各用各的则是另开的页签
const memorySession = () => {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: key => void map.delete(key)
  };
};
// 一份同源共用的 Web Locks 桩（navigator.locks）：锁跟着页面走——页一结束（刷新、关掉、崩掉）由浏览器自动放开，
// 不靠任何离页事件。forPage(page) 给这一页一个 navigator.locks；end(page) 模拟这一页没了，它攥着的锁随即放开
export function newLocks() {
  const held = new Map(); // 锁名 → 攥着它的页面
  return {
    forPage(page) {
      return {
        request(name, _options, callback) {
          if (held.has(name)) return Promise.resolve(callback(null));
          held.set(name, page);
          return Promise.resolve(callback({ name }));
        },
        query() {
          return Promise.resolve({ held: [...held.keys()].map(name => ({ name })), pending: [] });
        }
      };
    },
    end(page) {
      for (const [name, owner] of held) if (owner === page) held.delete(name);
    }
  };
}
const media = () => ({ matches: false, addEventListener: noop, removeEventListener: noop });
const element = () => ({
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
  dataset: {},
  style: { setProperty: noop, removeProperty: noop },
  addEventListener: noop,
  // 预演把浮层挂进面板、再挂回 body 的那一挪（20-viewer.js 的 placeViewer）
  appendChild: noop,
  setAttribute: noop,
  removeAttribute: noop,
  getAttribute: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  textContent: "",
  innerHTML: "",
  value: ""
});
const stubs = {
  window: { YAN_PROMPTS: { tools: {} }, addEventListener: noop, removeEventListener: noop },
  document: {
    documentElement: element(),
    body: element(),
    querySelector: () => element(),
    querySelectorAll: () => [],
    addEventListener: noop,
    createElement: element,
    hidden: false
  },
  localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
  matchMedia: media,
  navigator: { onLine: true },
  location: { protocol: "http:", hostname: "127.0.0.1" },
  innerWidth: 1200,
  innerHeight: 800,
  requestAnimationFrame: noop,
  cancelAnimationFrame: noop,
  indexedDB: { open: () => ({}) },
  performance: globalThis.performance,
  crypto: globalThis.crypto,
  CSS: { escape: value => String(value) },
  // 页面代码自己排的定时器（存盘的退避重试之类）不拖住测试进程：测完就退
  setTimeout: (...args) => setTimeout(...args).unref(),
  clearTimeout,
  setInterval: (...args) => setInterval(...args).unref(),
  clearInterval,
  console
};

/**
 * 取出指定名字的函数（与顶层常量）。每次调用都是一份新的闭包，测试之间互不串状态
 * @param {string[]} names
 * @param {{ session?: ReturnType<typeof memorySession>, storage?: object, events?: [string, Function][], locks?: object }} [options]
 *   session：这一趟的 sessionStorage（页签约号存在里面）；storage：localStorage 桩（默认是永远读不到东西的桩）；
 *   events：给了就把 window.addEventListener 的监听记进去（[type, fn]），测 pagehide 之类用；
 *   locks：这一页的 navigator.locks（newLocks().forPage(page)）；不给时 navigator 上没有 locks
 * @returns {Record<string, any>}
 */
export function load(names, { session, storage, events, locks } = {}) {
  const win = events
    ? { ...stubs.window, addEventListener: (type, fn) => void events.push([type, fn]), removeEventListener: noop }
    : stubs.window;
  const scope = {
    ...stubs,
    window: win,
    sessionStorage: session || memorySession(),
    localStorage: storage || stubs.localStorage,
    navigator: locks ? { ...stubs.navigator, locks } : stubs.navigator
  };
  const factory = new Function(...Object.keys(scope), `"use strict";\n${promptTools}\n${body}\nreturn { ${names.join(", ")} };`);
  return factory(...Object.values(scope));
}
