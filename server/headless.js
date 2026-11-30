// 言 · 桥接 · 检索与翻网页用的无头浏览器：直接请求被搜索引擎认作脚本（回答非所问的十条）、网页要跑脚本才出内容、站点拒了直接请求时，
// 用本机已找到的浏览器开页，先找 Edge，再找 Chrome；不会因 Edge 启动或取页失败换 Chrome，也不借游目的自带内核。
// 配置目录在系统临时目录（server.js 定）；按需启动，无任务三分钟后关闭，配置目录留作下回使用。
// CDP Fetch 跳过图、媒体与字体，并检查所拦到的请求；浏览器另经本机代理，代理建连时使用已校验的地址（headless-proxy.js）。
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { browserFiles, killTree, killTreeSync, OWN_GROUP } = require("./platform.js");
const createPublicProxy = require("./headless-proxy.js");

const MAX_TABS = 3,
  IDLE_MS = 3 * 60 * 1000,
  HTML_LIMIT = 3 * 1024 * 1024,
  SKIPPED = new Set(["Image", "Media", "Font"]);
let home = () => null,
  current = null,
  starting = null,
  idleTimer = null,
  busy = 0;
const waiting = [],
  ownedChildren = new Set(); // 桥接自己启动的进程：有 PID 即登记，不等它成为 current。

function configure(options) {
  home = options.home;
}
function executable() {
  const files = browserFiles();
  for (const name of ["msedge", "chrome"]) {
    const hit = files[name].find(file => fs.existsSync(file));
    if (hit) return hit;
  }
  return null;
}
// 本机没有 Edge / Chrome 的（Mac 上可能），这一路就不走
function available() {
  return !!home() && !!executable();
}

// 一条连到浏览器的 WebSocket，各页以 flatten 的会话挂在上面
function connect(endpoint, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(endpoint),
      pending = new Map(),
      listeners = new Map();
    let seq = 0;
    const failPending = error => {
      for (const call of pending.values()) {
        clearTimeout(call.timer);
        call.fail(error);
      }
      pending.clear();
    };
    const disconnect = error => {
      clearTimeout(handshake);
      reject(error);
      failPending(error);
      if (current?.ws === ws) current = null;
      try {
        ws.close();
      } catch {}
    };
    const handshake = setTimeout(() => disconnect(Error("连接浏览器调试口超时")), timeout);
    const browser = {
      ws,
      /** @type {(() => void) | undefined} */
      onTimeout: undefined,
      send(method, params = {}, sessionId) {
        if (ws.readyState !== 1) return Promise.reject(Error("浏览器已断开"));
        const id = ++seq;
        return new Promise((ok, fail) => {
          const timer = setTimeout(() => {
            // 调试口不回音时，不能把页签配额永久扣住；丢掉这条连接，下回重新启动。
            disconnect(Error(`浏览器调试请求超时：${method}`));
            browser.onTimeout?.();
          }, timeout);
          pending.set(id, { ok, fail, timer });
          try {
            ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
          } catch (error) {
            pending.delete(id);
            clearTimeout(timer);
            fail(error);
          }
        });
      },
      listen(sessionId, handler) {
        listeners.set(sessionId, handler);
        return () => listeners.delete(sessionId);
      }
    };
    ws.onopen = () => {
      clearTimeout(handshake);
      resolve(browser);
    };
    ws.onerror = () => disconnect(Error("连不上浏览器的调试口"));
    ws.onmessage = ({ data }) => {
      let message;
      try {
        message = JSON.parse(String(data));
      } catch {
        return;
      }
      if (message.id) {
        const call = pending.get(message.id);
        pending.delete(message.id);
        if (call) clearTimeout(call.timer);
        if (message.error) call?.fail(Error(message.error.message));
        else call?.ok(message.result);
      } else if (message.sessionId)
        try {
          listeners.get(message.sessionId)?.(message);
        } catch {}
    };
    ws.onclose = () => {
      clearTimeout(handshake);
      const error = Error("浏览器已断开");
      reject(error);
      failPending(error);
      if (current?.ws === ws) current = null;
    };
  });
}

// 按 DevToolsActivePort 试连仍占着配置目录的旧实例，只为在启动新实例前关掉它
async function adopt(dir) {
  try {
    const [port, route] = fs.readFileSync(path.join(dir, "DevToolsActivePort"), "utf8").trim().split(/\r?\n/);
    if (!/^\d+$/.test(port) || !route?.startsWith("/devtools/browser/")) return null;
    return await connect(`ws://127.0.0.1:${port}${route}`);
  } catch {
    return null;
  }
}
async function launch() {
  const file = executable(),
    dir = home();
  if (!file || !dir) throw Error("本机没有 Edge 或 Chrome");
  fs.mkdirSync(dir, { recursive: true });
  const adopted = await adopt(dir);
  if (adopted) {
    // 旧实例的代理属于上回桥接，不能接着用；先让 Cookie 落盘，再带这次的代理重新起。
    await adopted.send("Browser.close").catch(() => {});
    adopted.ws.close();
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  const proxy = await createPublicProxy();
  const child = spawn(
    file,
    [
      "--headless=new",
      `--proxy-server=${proxy.url}`,
      "--proxy-bypass-list=<-loopback>",
      "--edge-skip-compat-layer-relaunch",
      "--remote-debugging-port=0",
      `--user-data-dir=${dir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      "--disk-cache-size=33554432",
      "--mute-audio",
      "about:blank"
    ],
    { stdio: ["ignore", "ignore", "pipe"], windowsHide: true, ...OWN_GROUP }
  );
  if (child.pid) {
    ownedChildren.add(child);
    child.once("exit", () => ownedChildren.delete(child));
  }
  const endpoint = await new Promise((resolve, reject) => {
    let said = "",
      done = false;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(() => finish(Error("浏览器 15 秒没起来")), 15000);
    // 一直读着：管道满了浏览器会卡在写日志上
    child.stderr.on("data", chunk => {
      if (done) return;
      said += chunk;
      const hit = said.match(/DevTools listening on (ws:\/\/\S+)/);
      if (hit) finish(null, hit[1]);
    });
    child.once("error", error => finish(error));
    child.once("exit", code => finish(Error(`浏览器起来就退了（${code}）`)));
  }).catch(error => {
    proxy.close();
    killTree(child);
    throw error;
  });
  const browser = await connect(endpoint).catch(error => {
    proxy.close();
    killTree(child);
    throw error;
  });
  browser.onTimeout = () => {
    proxy.close();
    killTree(child);
  };
  child.once("exit", () => proxy.close());
  browser.ws.addEventListener("close", () => proxy.close());
  return Object.assign(browser, { child, proxy });
}
async function ensure() {
  if (current) return current;
  starting ||= launch()
    .then(async browser => {
      // 无头的 UA 里写着 HeadlessChrome，有的站一眼认出：换回平常的写法。
      // UA 就绪之后再交给所有排队的页面，避免并发请求拿到尚未初始化的浏览器。
      try {
        const userAgent = String((await browser.send("Browser.getVersion")).userAgent).replace("HeadlessChrome", "Chrome");
        return (current = Object.assign(browser, { userAgent }));
      } catch (error) {
        browser.proxy.close();
        killTree(browser.child);
        throw error;
      }
    })
    .finally(() => (starting = null));
  return starting;
}
// 关之前先 Browser.close：让它把 Cookie 落了盘再走
function shutdown() {
  const browser = current;
  current = null;
  if (!browser) return;
  browser.send("Browser.close").catch(() => {});
  setTimeout(() => {
    try {
      browser.ws.close();
    } catch {}
    killTree(browser.child);
  }, 2000).unref?.();
}
process.on("exit", () => {
  for (const child of ownedChildren) killTreeSync(child);
});

// 至多同开三页；排着的直接接过腾出的那一格，不另计数
async function acquire(signal) {
  signal.throwIfAborted();
  clearTimeout(idleTimer);
  if (busy < MAX_TABS) {
    busy++;
    return;
  }
  await new Promise((resolve, reject) => {
    const enter = () => {
      signal.removeEventListener("abort", cancel);
      resolve(null);
    };
    const cancel = () => {
      const at = waiting.indexOf(enter);
      if (at >= 0) waiting.splice(at, 1);
      reject(signal.reason);
    };
    waiting.push(enter);
    signal.addEventListener("abort", cancel, { once: true });
  });
}
function release() {
  const next = waiting.shift();
  if (next) return next();
  if (--busy) return;
  idleTimer = setTimeout(shutdown, IDLE_MS);
  idleTimer.unref?.();
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// 共享的浏览器启动与 CDP 回复不能被单页的超时掐掉；只收掉该页的等待，迟到的结果仍有人接。
/** @template T @param {Promise<T>} promise @param {AbortSignal} signal @returns {Promise<T>} */
function within(promise, signal) {
  return new Promise((resolve, reject) => {
    const done = (settle, value) => {
      signal.removeEventListener("abort", cancel);
      settle(value);
    };
    const cancel = () => done(reject, signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    Promise.resolve(promise).then(
      value => done(resolve, value),
      error => done(reject, error)
    );
    if (signal.aborted) cancel();
  });
}
// 开一页并取回至多 HTML_LIMIT 个字符。gate 由调用方传入，供 CDP Fetch 拦到的请求检查。
// waitFor 给选择器时轮询它，到期限仍会取页；否则限时等 load，再等正文字数稳定或用完余下时间。
/** @param {string} url @param {{ gate?: (url: URL) => Promise<unknown>, waitFor?: string, timeout?: number, signal?: AbortSignal }} [options] */
async function render(url, { gate, waitFor = "", timeout = 20000, signal } = {}) {
  const deadline = Date.now() + timeout,
    limit = AbortSignal.timeout(timeout),
    stop = signal ? AbortSignal.any([signal, limit]) : limit;
  await acquire(stop);
  try {
    stop.throwIfAborted();
    const browser = await within(ensure(), stop);
    stop.throwIfAborted();
    const target = browser.send("Target.createTarget", { url: "about:blank" });
    // 取消时创建请求可能仍在路上：若后来拿到了页签，仍须关闭它。
    const { targetId } = await within(target, stop).catch(error => {
      void target.then(({ targetId }) => browser.send("Target.closeTarget", { targetId })).catch(() => {});
      throw error;
    });
    try {
      stop.throwIfAborted();
      const { sessionId } = await within(browser.send("Target.attachToTarget", { targetId, flatten: true }), stop),
        send = async (method, params) => {
          stop.throwIfAborted();
          return within(browser.send(method, params, sessionId), stop);
        };
      let loaded = null;
      const onLoad = new Promise(resolve => (loaded = resolve));
      const unlisten = browser.listen(sessionId, ({ method, params }) => {
        if (method === "Page.loadEventFired") loaded();
        if (method !== "Fetch.requestPaused") return;
        const { requestId, request, resourceType } = params,
          refuse = () => send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => {});
        if (SKIPPED.has(resourceType)) return void refuse();
        let target;
        try {
          target = new URL(request.url);
        } catch {
          return void refuse();
        }
        gate(target).then(() => send("Fetch.continueRequest", { requestId }).catch(() => {}), refuse);
      });
      try {
        await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
        await send("Emulation.setUserAgentOverride", { userAgent: browser.userAgent, acceptLanguage: "zh-CN,zh;q=0.9,en;q=0.7" });
        await send("Page.enable");
        const navigation = await send("Page.navigate", { url });
        if (navigation.errorText) throw Error(`网页打不开（${navigation.errorText}）`);
        const probe = async expression => {
          const result = await send("Runtime.evaluate", { expression, returnByValue: true }).catch(() => null);
          stop.throwIfAborted();
          return result?.result?.value;
        };
        if (waitFor) {
          const check = `!!document.querySelector(${JSON.stringify(waitFor)})`;
          // 为最后一次取正文留出少许时间，不把整个期限耗在等选择器上。
          while (Date.now() + 1000 < deadline && !(await probe(check))) await within(pause(200), stop);
        } else {
          // load 迟迟不来的（长连接、广告位）不死等：至多十秒，之后看字数
          await within(Promise.race([onLoad, pause(Math.max(0, Math.min(10000, deadline - Date.now() - 1000)))]), stop);
          let last = -1;
          for (;;) {
            const size = Number(await probe("document.body ? document.body.innerText.length : 0")) || 0;
            if ((size === last && size > 0) || Date.now() + 1500 > deadline) break;
            last = size;
            await within(pause(500), stop);
          }
        }
        const page = await probe(
          `({ html: document.documentElement.outerHTML.slice(0, ${HTML_LIMIT}), url: location.href, title: document.title })`
        );
        if (!page) throw Error("没能取回网页内容");
        return page;
      } finally {
        unlisten();
      }
    } finally {
      browser.send("Target.closeTarget", { targetId }).catch(() => {});
    }
  } finally {
    release();
  }
}

module.exports = { configure, available, render, connect };
