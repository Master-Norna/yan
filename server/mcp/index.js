// 言 · MCP 服务池：按设置里的配置起、连各个 MCP 服务，接口只有两个——
//   POST /api/mcp/list  { servers: { 名字: 配置 }, restart?: [名字] }  → 各服务的工具、说明，或连不上的原因
//   POST /api/mcp/call  { server, config, tool, arguments, timeout? }   → 那件工具的结果
// 配置照通行的 mcpServers 写法：本机进程给 command / args / cwd / env，远端给 url / headers（旧式 SSE 另写 type: "sse"）。
// 连接按名字复用，连接相关的几项变了就重连；进程随桥接退出一并结束
"use strict";
const { sendJson, readJson, jsonRoute, requestSignal, errorText } = require("../http.js");
const { pathIsInside } = require("../work/paths.js");
const fs = require("node:fs");
const path = require("node:path");
const { McpClient } = require("./client.js");

// stage：游目自己的浏览器只递几项选择，由桥接拼成整条（见 server/stage.js 的 prepareMcp）
const CONNECTION_KEYS = ["command", "args", "cwd", "env", "url", "headers", "type", "transport", "stage"];
// 服务把图存进了文件、只回一条链接（Playwright 截图时模型给了 filename 就是这样：图落盘，回一行「- [Screenshot](./x.png)」）：
// 读出来补进结果，页面照有图处理。只认本机进程的服务（路径按它的工作目录解析，言不给 roots，它也以此为准）、
// 链到确实存在的图片文件、不过 8MB、至多四张；结果里本就有图的不补
const LINKED_IMAGES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
function outputDirArg(args) {
  if (!Array.isArray(args)) return null;
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i] ?? "");
    if (arg === "--output-dir") return typeof args[i + 1] === "string" ? args[i + 1] : null;
    if (arg.startsWith("--output-dir=")) return arg.slice("--output-dir=".length) || null;
  }
  return null;
}
async function attachLinkedImages(result, config) {
  const content = result?.content;
  if (!config?.command || !Array.isArray(content) || content.some(item => item?.type === "image")) return;
  const text = content
    .filter(item => item?.type === "text")
    .map(item => item.text)
    .join("\n");
  // 本机 MCP 返回的文字不能自行扩大文件读取范围。
  // 工作目录之外，只有服务启动参数里显式指定的 --output-dir 可以作为截图来源。
  const outputArg = outputDirArg(config.args);
  const cwd = path.resolve(config.cwd || process.cwd());
  const allowed = [cwd, ...(typeof outputArg === "string" ? [path.resolve(cwd, outputArg)] : [])];
  const roots = await Promise.all(allowed.map(dir => fs.promises.realpath(dir).catch(() => null)));
  const files = new Set();
  for (const [, target] of text.matchAll(/\]\(([^)\n]+?\.(?:png|jpe?g|webp|gif))\)/gi)) {
    if (files.size >= 4) break;
    files.add(path.resolve(cwd, target.trim()));
  }
  for (const file of files)
    try {
      const real = await fs.promises.realpath(file);
      if (!roots.some(root => root && pathIsInside(root, real))) continue;
      const stat = await fs.promises.stat(real);
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024) continue;
      content.push({
        type: "image",
        mimeType: LINKED_IMAGES[path.extname(real).toLowerCase()],
        data: (await fs.promises.readFile(real)).toString("base64")
      });
    } catch {}
}

module.exports = function createMcp({ version, toolEnv, prepare = config => config, configured = null }) {
  /** @type {Map<string, { key: string, client: McpClient, ready: Promise<McpClient>, retryAt?: number }>} */
  const clients = new Map();
  const keyOf = config => JSON.stringify(CONNECTION_KEYS.map(key => config[key]));

  function ensure(name, config, holdFailed = false) {
    const key = keyOf(config);
    let entry = clients.get(name);
    if (entry && (entry.key !== key || (entry.client.closed && !(holdFailed && entry.retryAt > Date.now())))) {
      entry.client.close();
      entry = null;
    }
    if (!entry) {
      /** @type {any} */
      let client = null;
      /** @type {Promise<any>} */
      let ready;
      try {
        // 起之前可再补几项（游目要的浏览器接法，见 server/stage.js 的 prepareBrowser）；缓存仍按人写的配置认
        client = new McpClient({ name, config: prepare(config), version, toolEnv });
        ready = client.connect();
        // 连不上的收掉，下次用到时重来
        ready.catch(() => client.close());
      } catch (error) {
        // 补不上接法（见 server/stage.js 的 prepareBrowser）：只有这一个服务起不来，别把整张服务列表带塌。
        // 交回一条已收起的替身（下次用到时照常重试），错误照常由 /api/mcp/list 报到那张卡上
        client = { closed: true, close() {} };
        ready = Promise.reject(error);
        ready.catch(() => {});
      }
      entry = { key, client, ready };
      clients.set(name, entry);
    }
    return entry;
  }
  function drop(name) {
    clients.get(name)?.client.close();
    clients.delete(name);
  }

  const changed = () => Object.assign(Error("MCP 工具定义或配置已变，请刷新后重试。"), { toolsChanged: true });
  // 同一连接的清单请求也复用：部分交付超时只结束页面的等待，不取消正在进行的握手或刷新。
  const listings = new WeakMap();
  function listOne(entry) {
    let listing = listings.get(entry);
    if (!listing) {
      listing = (async () => {
        try {
          const client = await entry.ready;
          if (client.toolsChanged) {
            const revision = await client.refreshTools();
            client.toolsChanged = client.toolsRevision !== revision;
          }
          return {
            ok: true,
            server: client.server,
            instructions: client.instructions,
            tools: client.tools.map(({ name, title, description, inputSchema, annotations }) => ({
              name,
              title,
              description,
              inputSchema,
              annotations
            }))
          };
        } catch (error) {
          // 连上了、只是刷新失败：留着旧表与标记，下一回再试；一次抖动不该把整台服务摘掉。
          const client = entry.client;
          if (client?.tools?.length) {
            client.toolsChanged = true;
            return {
              ok: true,
              server: client.server,
              instructions: client.instructions,
              tools: client.tools.map(({ name, title, description, inputSchema, annotations }) => ({
                name,
                title,
                description,
                inputSchema,
                annotations
              }))
            };
          }
          entry.retryAt ||= Date.now() + 30000;
          return { ok: false, error: String(error.message || error) };
        }
      })().finally(() => listings.delete(entry));
      listings.set(entry, listing);
    }
    return listing;
  }

  const handleList = jsonRoute(
    async ({ servers = {}, restart = [], partial = false }) => {
      // 先比较全部连接配置，再对池产生任何副作用；旧页不能借空清单关掉新页的服务。
      if (configured) {
        const current = configured();
        if (
          Object.keys(servers).length !== Object.keys(current).length ||
          Object.keys(servers).some(name => !Object.hasOwn(current, name) || keyOf(servers[name]) !== keyOf(current[name]))
        )
          throw changed();
      }
      for (const name of [...clients.keys()]) if (!servers[name] || restart.includes(name)) drop(name);
      const names = Object.keys(servers);
      const states = await Promise.all(
        names.map(async name => {
          const listing = listOne(ensure(name, servers[name], partial));
          if (!partial) return listing;
          let timer;
          try {
            return await Promise.race([
              listing,
              new Promise(resolve => (timer = setTimeout(() => resolve({ ok: false, pending: true }), 5000)))
            ]);
          } finally {
            clearTimeout(timer);
          }
        })
      );
      return { servers: Object.fromEntries(names.map((name, i) => [name, states[i]])) };
    },
    error => errorText(error, Infinity)
  );

  async function handleCall(req, res) {
    // 页面那头停了（用户按了停止）：连接一断，就告诉服务端取消这次调用；还在等连接、等工具清单时停的，就不发了
    const signal = requestSignal(res);
    try {
      const body = await readJson(req);
      // 只接受 /api/mcp/list 当前登记过的服务与连接配置。页面不能借调用接口临时
      // 起任意 MCP 进程、改远端地址或传入一件未列出的工具。
      if (configured) {
        const current = configured();
        if (!Object.hasOwn(current, body.server) || keyOf(current[body.server]) !== keyOf(body.config || {})) throw changed();
      }
      const entry = clients.get(body.server);
      if (!entry || entry.key !== keyOf(body.config || {})) {
        // 桥接重启后页面仍可能缓存旧清单：显式要求重新登记，避免每轮调用都失败。
        sendJson(res, 400, { error: "MCP 服务未登记或配置已改变，请重新加载工具清单", toolsChanged: true });
        return;
      }
      // 校验登记过的配置后仍沿用 ensure() 的断线重连语义。
      const client = await ensure(body.server, body.config).ready;
      // 清单未变时在路由先拦；有变更时由调用处重拉一次并核对最新清单。
      if (!client.toolsChanged && !client.tools.some(item => item.name === body.tool)) {
        sendJson(res, 409, { error: "MCP 工具未在当前服务清单中", toolsChanged: true });
        return;
      }
      const result = await client.call(body.tool, body.arguments || {}, {
        // setTimeout 超过 2^31-1 毫秒会溢出成立刻到时：封顶
        timeout: Number(body.timeout) > 0 ? Math.min(Number(body.timeout) * 1000, 2 ** 31 - 1) : undefined,
        signal,
        expected: body.expected
      });
      // 补图用实际起连接的那一份配置：游目只递几项选择，command / cwd 是 prepareMcp 展开后挂进 client.config 的，
      // 拿原始选择项（没有 command）会直接跳过，命名截图就只剩一行链接
      await attachLinkedImages(result, client.config);
      sendJson(res, 200, { result, toolsChanged: client.toolsChanged });
    } catch (error) {
      if (!res.destroyed)
        sendJson(res, error.toolsChanged ? 409 : 400, {
          error: String(error.message || error),
          ...(error.toolsChanged ? { toolsChanged: true } : {})
        });
    }
  }

  process.on("exit", () => {
    for (const { client } of clients.values()) client.close();
  });

  // 换存储位置时把连接全收掉：服务的路径在准备时按当时的根拼死，连接复用也不以根为键。
  // 收掉之后，下一次取工具清单会按新根重新 prepare（见 server.js 的 beforeMove）
  function closeAll() {
    for (const { client } of clients.values()) client.close();
    clients.clear();
  }

  return { closeAll, routes: { "POST /api/mcp/list": handleList, "POST /api/mcp/call": handleCall } };
};
module.exports.attachLinkedImages = attachLinkedImages;
