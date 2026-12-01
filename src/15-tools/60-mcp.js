// 言 · MCP：把设置里接入的 MCP 服务的工具登记进注册表。连接、握手与协议细节都在桥接那头（server/mcp/），这里只管三件事：
// 拉来各服务的工具、按用户配置决定怎么交给模型、调用时照三档权限请示。
// 默认逐件摊开，与内置工具无异；明确选按需或超过接口件数上限时按需给——模型只见一张目录，外加 mcp_describe（查参数）与 mcp_call（调用）两件，
// 每一问只多背一张目录。接一个没见过的服务只需在设置里添一条配置，这里不用改
/**
 * @typedef {{ name: string, title?: string, description?: string, inputSchema: Record<string, any>, annotations?: Record<string, any> }} McpToolSpec
 * @typedef {{ ok: boolean, pending?: boolean, error?: string, tools?: McpToolSpec[], instructions?: string, server?: Record<string, any> }} McpServerState
 */
/** @type {{ key: string, loading: Promise<void>|null, servers: Record<string, McpServerState>, lazy: string[], overflow: string[], retryAt: number, waitWarned: boolean, pendingRegister: boolean }} */
const mcp = { key: "", loading: null, servers: {}, lazy: [], overflow: [], retryAt: 0, waitWarned: false, pendingRegister: false };
const MCP_OVERFLOW_KEY = "yan-mcp-overflow";
function readMcpOverflowNotified() {
  try {
    return localStorage.getItem(MCP_OVERFLOW_KEY) || "";
  } catch {
    return "";
  }
}
function writeMcpOverflowNotified(value) {
  try {
    if (value) localStorage.setItem(MCP_OVERFLOW_KEY, value);
    else localStorage.removeItem(MCP_OVERFLOW_KEY);
  } catch {}
}
let mcpOverflowNotified = readMcpOverflowNotified();
function flushPendingMcpRegister() {
  if (!mcp.pendingRegister) return;
  mcp.pendingRegister = false;
  registerMcpTools();
  renderMcpStatus();
}

/** 设置里的全部配置：{ 名字: { command, args, cwd, env } 或 { url, headers, type }，另可带 disabled / autoApprove / readOnlyTools / timeout / load / note } */
// 游目自己的浏览器在 MCP 里的名字（设置 → 游目里开着才有，见 src/26-stage/40-settings.js）
const STAGE_SERVER = "游目";
// 人在设置 → MCP 里接的
function mcpUserConfigs() {
  return store.settings.mcpServers;
}
// 运行时认的：人接的，加上游目自己的浏览器（设置 → 游目里开着时，名叫「游目」，见 src/26-stage/40-settings.js）
function mcpConfigs() {
  const builtin = stageBuiltinConfig();
  return builtin ? { ...store.settings.mcpServers, [STAGE_SERVER]: builtin } : store.settings.mcpServers;
}
function mcpActiveConfigs() {
  return Object.fromEntries(Object.entries(mcpConfigs()).filter(([, config]) => !config.disabled));
}
// 配置变了（或还没拉过）就去桥接那头拉一遍；发请求前先等它，头一问就带得上。restart 里的服务断开重连
function mcpReady(restart = []) {
  const servers = mcpActiveConfigs(),
    key = JSON.stringify(servers);
  if (key === mcp.key && !restart.length && (mcp.loading || !mcp.retryAt || Date.now() < mcp.retryAt))
    return mcp.loading || Promise.resolve();
  if (key !== mcp.key) {
    mcp.loading = null;
    mcp.servers = {};
    mcp.pendingRegister = false;
    registerMcpTools({ settling: true });
    renderMcpStatus();
  }
  mcp.key = key;
  mcp.retryAt = 0;
  mcp.waitWarned = false;
  // 空清单也报给桥接：停用最后一个服务后，旧会话要靠这一回报才会关掉（见 server/mcp/index.js 的 drop）。
  // 不会因此多报——清单没变的调用在上面就返回了
  // 修改设置后先确认正本写入，再让共享服务池按新清单连接；未改设置的查询不额外写盘。
  const list = () => bridge("/api/mcp/list", { servers, restart, partial: true }, AbortSignal.timeout(90000));
  const base = configBase ? JSON.parse(configBase).settings : null;
  const needsSave =
    bootstrap.store?.root &&
    (!base ||
      JSON.stringify(base.mcpServers || {}) !== JSON.stringify(store.settings.mcpServers || {}) ||
      JSON.stringify(base.stage || {}) !== JSON.stringify(store.settings.stage || {}));
  const pending = needsSave
    ? flushConfig().then(saved => {
        if (!saved || key !== JSON.stringify(mcpActiveConfigs())) throw Error(t("MCP 工具定义或配置已变，请刷新后重试。"));
        return list();
      })
    : list();
  const loading = pending
    .then(
      data => {
        if (mcp.loading !== loading) return;
        mcp.servers = data.servers || {};
        if (Object.values(mcp.servers).some(state => state.pending)) mcp.retryAt = Date.now() + 1000;
        else if (Object.values(mcp.servers).some(state => !state.ok)) mcp.retryAt = Date.now() + 30000;
      },
      error => {
        if (mcp.loading !== loading) return;
        // 桥接本身不认或没回话：记下原因，下一问到期再试
        mcp.retryAt = Date.now() + 30000;
        mcp.servers = Object.fromEntries(Object.keys(servers).map(name => [name, { ok: false, error: String(error.message || error) }]));
        // 另页更新配置时尽快对齐，下一问按新清单取工具。
        if (bootstrap.store?.root) void refreshConfigFromDisk();
      }
    )
    .then(() => {
      if (mcp.loading !== loading) return;
      mcp.loading = null;
      // 已发出去的工具中途不能删、也不能换身份：进行中的一答按开工时的快照核对（见 00-registry.js 的 toolAccessDenied），
      // 同页另起的一答则现取一份。所以只有新表会动到已登记的 MCP 工具时才非等回合结束不可；
      // 只是多出几件（慢服务这时才连上）当场装无妨——跑着的那一答本就看不到新工具，别的对话却能立即用上。
      const plan = planMcpRegister();
      if (activeToolTurns > 0 && !mcpRegisterSafe(plan)) mcp.pendingRegister = true;
      else {
        mcp.pendingRegister = false;
        registerMcpTools({ plan });
      }
      renderMcpStatus();
      if (Object.values(mcp.servers).some(state => state.pending))
        setTimeout(() => {
          if (mcp.key === key && !mcp.loading && Object.values(mcp.servers).some(state => state.pending)) void mcpReady();
        }, 1100);
    });
  mcp.loading = loading;
  return loading;
}
// 首问等一个短窗口；慢或坏掉的外部服务不应挡住内置工具与正文。
// 等的是这一次连接请求（桥接 5 秒内一定回 partial），不是等后台重试留下的挂起清空——
// 挂死的服务会一直 pending，照它等等于每一问都白吃满 10 秒（2026-12-01 审 #421 时实测）。
async function mcpForTurn() {
  const loading = mcpReady();
  if (!mcp.loading || Object.values(mcp.servers).some(state => state.ok)) return;
  let timer;
  const ready = await Promise.race([loading.then(() => true), new Promise(resolve => (timer = setTimeout(() => resolve(false), 10000)))]);
  clearTimeout(timer);
  if (!ready && !mcp.waitWarned) {
    mcp.waitWarned = true;
    toast(t("外部服务仍在连接，本问先使用已就绪的工具"));
  }
}
// 件数超限才用已有的目录机制；优先折叠件数最多的服务，减少受影响的服务数量。
// 不按定义字数猜测，不修改用户配置，也不截掉工具。
/** @param {{ server: string, count: number }[]} inline @param {number} builtinCount @param {boolean} hasLazy */
function mcpOverflowServers(inline, builtinCount, hasLazy) {
  let count = builtinCount + inline.reduce((sum, item) => sum + item.count, 0) + (hasLazy ? 2 : 0);
  const overflow = [];
  for (const item of [...inline].sort((a, b) => b.count - a.count)) {
    if (count <= 128) break;
    if (!hasLazy && !overflow.length) count += 2;
    overflow.push(item.server);
    count -= item.count;
  }
  return overflow;
}
// 这一回该装成什么样：哪些服务逐件摊开、哪些按需给、哪几件要折进目录，以及每一件的身份。
// 只算不动 TOOLS——先算清楚，才知道现在装会不会动到已经发给模型的那几件（见 mcpRegisterSafe）。
function planMcpRegister() {
  const configs = mcpConfigs(),
    inline = [],
    lazy = [];
  for (const [server, state] of Object.entries(mcp.servers)) {
    if (!state.ok || !configs[server] || configs[server].disabled) continue;
    if (configs[server].load === "lazy") lazy.push(server);
    else inline.push({ server, specs: uniqueBy(state.tools, spec => spec.name) });
  }
  // 与 server/model/index.js 的 TOOLS_LIMIT 对齐。按可能给出的内置工具数预留，
  // 以免换对话、预设或旁注时更改整张注册表；只将必要的服务转为目录，不丢工具。
  // 算的时候 TOOLS 里还留着上一回的 MCP 工具，不能算进内置件数。
  const builtinCount = [...TOOLS.values()].filter(tool => !tool.mcp && tool.run && tool.offer !== false).length;
  const overflow = mcpOverflowServers(
    inline.map(item => ({ server: item.server, count: item.specs.length })),
    builtinCount,
    lazy.length > 0
  );
  lazy.push(...overflow);
  /** @type {Map<string, string|undefined>} 名字 → 身份：装进去的每一件 */
  const tools = new Map();
  for (const { server, specs } of inline) {
    if (overflow.includes(server)) continue;
    for (const spec of specs) {
      const tool = mcpInlineTool(server, spec);
      // 极少见的剩余哈希撞名也不覆盖已登记的工具；执行时另核对本答拿到的身份。
      if (!tools.has(tool.name)) tools.set(tool.name, tool.mcpIdentity);
    }
  }
  if (lazy.length) {
    const identity = mcpLazyIdentity(lazy);
    MCP_LAZY_TOOLS.forEach(tool => tools.set(tool.name, identity));
  }
  return { inline, lazy, overflow, tools };
}
// 现在装安不安全：已登记的每一件 MCP 工具，新表里都还在、身份也一样。
// 有一件要删或要换身份就不安全——进行中的那一答还拿着旧的那份（见 00-registry.js 的 toolAccessDenied），
// 它下一步就会撞上「工具已变」，或者干脆在表里找不到。
function mcpRegisterSafe(plan) {
  for (const [name, tool] of TOOLS) {
    if (!tool.mcp) continue;
    if (!plan.tools.has(name) || plan.tools.get(name) !== tool.mcpIdentity) return false;
  }
  return true;
}
// 按需给的那两件的身份随清单变：清单变了，模型上一回查到的目录也不再作数
function mcpLazyIdentity(lazy) {
  return JSON.stringify(lazy.map(server => [server, mcpConfigs()[server], mcp.servers[server]?.tools]));
}
function registerMcpTools({ settling = false, plan = planMcpRegister() } = {}) {
  for (const [name, tool] of TOOLS) if (tool.mcp) TOOLS.delete(name);
  mcp.lazy = plan.lazy;
  mcp.overflow = plan.overflow;
  for (const { server, specs } of plan.inline) {
    if (plan.overflow.includes(server)) continue;
    for (const spec of specs) {
      const tool = mcpInlineTool(server, spec);
      if (TOOLS.has(tool.name)) continue;
      defineTool(tool);
    }
  }
  // 只有这一次注册还在过程中（收尾中或正在拉配置）才不谈超限：那时工具集还没定。
  // 后台重试留下的 pending（挂死的服务会一直挂着）不该压住提示——已连上的服务该算的都算过了，超限此刻已经成立。
  const pending = settling || !!mcp.loading;
  if (!pending) {
    const overflowKey = mcp.overflow.join("\n");
    if (overflowKey) {
      if (overflowKey !== mcpOverflowNotified) {
        mcpOverflowNotified = overflowKey;
        writeMcpOverflowNotified(overflowKey);
        toast(t`工具件数上限 128：${mcp.overflow.join("、")} 改为按需给，所有工具仍可调用`);
      }
    } else if (mcpOverflowNotified) {
      // 不再超限即清标记：网络掉一下、服务全断，也该在恢复后重新提示一次（2026-12-01 修）
      mcpOverflowNotified = "";
      writeMcpOverflowNotified("");
    }
  }
  if (mcp.lazy.length) {
    const identity = mcpLazyIdentity(mcp.lazy);
    MCP_LAZY_TOOLS.forEach(tool => defineTool({ ...tool, mcpIdentity: identity }));
  }
  // 整张表重建后再同步，免得仍可用的工具闪成「跳过」。
  if (pendingApprovals.size) renderApprovalBar();
  // 接没接浏览器类的服务，定顶栏那枚看台小屏挂不挂
  if (stage.ws && stage.connectionKey !== stageServiceKey()) stageDisconnect(stage.ws);
  stageSync();
}
// 服务自述的 readOnlyHint 不具备授权效力：外部服务只信用户亲自填的工具名（readOnlyTools）。
// 游目是言自己拉起、随包装的那份 Playwright，它的 type 标注与这份代码同源，可以照信；
// 它的「只读」说的是不改网页——browser_snapshot / browser_take_screenshot 会往工作目录落文件，这不归这层管。
/** @param {McpToolSpec} spec @param {string} server */
function mcpReadOnly(spec, server) {
  const config = mcpConfigs()[server];
  return (
    !!config &&
    ((server === STAGE_SERVER && !!config.stage && spec.annotations?.readOnlyHint === true) ||
      (Array.isArray(config.readOnlyTools) && config.readOnlyTools.includes(spec.name)))
  );
}
// 逐件摊开的：名字写成 mcp__服务__工具（接口只认字母数字与 _-，最长 64），说明与参数用服务端自带的
/**
 * @param {McpToolSpec} spec
 * @returns {Tool}
 */
function mcpInlineTool(server, spec) {
  const readOnly = mcpReadOnly(spec, server);
  return {
    name: mcpFunctionName(server, spec.name),
    label: server,
    mcp: true,
    server,
    mcpIdentity: JSON.stringify([server, mcpConfigs()[server], mcpToolIdentity(spec), readOnly]),
    schema: { description: spec.description || spec.title || spec.name, parameters: spec.inputSchema },
    lookup: readOnly,
    parallel: readOnly,
    sideEffect: !readOnly,
    approval: mcpApprovalHtml,
    digest: /** @type {true} */ (true),
    run: (step, args, ctx) => runMcpTool(step, server, spec.name, args, ctx)
  };
}
// 定义身份不随对象原地修改；用于开工时和准许之后的两次核对。
function mcpToolIdentity(spec) {
  return JSON.stringify([spec.name, spec.inputSchema, spec.description, spec.title, spec.annotations]);
}
function mcpFunctionName(server, tool) {
  const clean = text => text.replace(/[^A-Za-z0-9_-]/g, "");
  const name = `mcp__${clean(server) || `s${nameHash(server)}`}__${clean(tool) || `t${nameHash(tool)}`}`;
  // 原名本来合规且无分隔歧义时保留旧名；否则在原始二元组上取指纹，不能在清洗过的名字上取。
  if (
    name.length <= 64 &&
    server === clean(server) &&
    tool === clean(tool) &&
    server &&
    tool &&
    !server.includes("__") &&
    !tool.includes("__") &&
    !server.endsWith("_") &&
    !tool.startsWith("_")
  )
    return name;
  return `${name.slice(0, 55)}_${hashText(JSON.stringify([server, tool]))
    .split(":")[1]
    .padStart(8, "0")}`;
}
// 名字里用的短指纹：接口只认字母数字与 _-，hashText 带着「长度:」的前缀，只取后面的十六进制
function nameHash(text) {
  return hashText(text).split(":")[1].slice(0, 6);
}
// 服务把同一件工具列了两回（分页拉取重了之类）：只登记一回
function uniqueBy(list, key) {
  const seen = new Set();
  return list.filter(item => !seen.has(key(item)) && !!seen.add(key(item)));
}

/** @type {Tool[]} 按需给的两件：目录写在 mcp_describe 的说明里 */
const MCP_LAZY_TOOLS = [
  {
    name: "mcp_describe",
    label: "MCP",
    mcp: true,
    // 旁注也给：目录只列只读的几件，mcp_call 也只放这几件（逐件摊开的同此，见 mcpInlineTool 的 lookup）
    lookup: true,
    offer: ctx => mcpLazyServers(ctx.preset).some(server => mcpServerTools(server, ctx.lookup).length),
    vars: ctx => ({ directory: mcpDirectory(ctx.preset, ctx.lookup) }),
    parallel: true,
    // 目录在本机，随时可能撤权；不复用早先的参数表。
    run(step, args, ctx) {
      const state = mcpLazyServers(presetOf(ctx.conversation)).includes(args.server) ? mcp.servers[args.server] : null;
      step.title = `${args.server} · ${args.tools.join("、")}`;
      if (!state?.ok) return mcpUnknown(args.server, "", ctx);
      const found = args.tools.map(name => mcpServerTools(args.server, ctx.lookup).find(tool => tool.name === name)).filter(Boolean);
      if (!found.length) return mcpUnknown(args.server, args.tools.join("、"), ctx);
      const text = found
        .map(tool => {
          const mark = mcpReadOnly(tool, args.server) ? t("（只读）") : "";
          return t`## ${tool.name}${mark}\n${tool.description || tool.title || ""}\n参数：${JSON.stringify(tool.inputSchema)}`;
        })
        .join("\n\n");
      step.output = trimOutput(text);
      return { ok: true, content: text, display: `${found.length} 件` };
    }
  },
  {
    name: "mcp_call",
    label: "MCP",
    mcp: true,
    lookup: true,
    offer: ctx => mcpLazyServers(ctx.preset).some(server => mcpServerTools(server, ctx.lookup).length),
    sideEffect: true,
    approval: mcpApprovalHtml,
    digest: true,
    run(step, args, ctx) {
      if (!mcpLazyServers(presetOf(ctx.conversation)).includes(args.server)) return mcpUnknown(args.server, args.tool, ctx);
      const spec = mcp.servers[args.server]?.tools?.find(tool => tool.name === args.tool);
      step.title = `${args.server} · ${args.tool}`;
      if (!spec) return mcpUnknown(args.server, args.tool, ctx);
      if (ctx.lookup && !mcpReadOnly(spec, args.server))
        return { ok: false, content: t`旁注只查不改：${args.server} 的 ${args.tool} 不是只读的工具，此处不调`, display: "非只读" };
      // 外层只核了 server / tool；params 对着目标工具自己的参数表再理一遍
      const { args: inner, problems } = normalizeArguments(spec.inputSchema, args.params, true);
      if (problems.length)
        return {
          ok: false,
          content: prompt("mcp.badArgs", {
            server: args.server,
            tool: args.tool,
            problems: problems.join("；"),
            hint: schemaHint(spec.inputSchema)
          }),
          display: "参数不合要求"
        };
      return runMcpTool(step, args.server, args.tool, inner, ctx);
    }
  }
];
// 按需给的服务里，预设挑中的那几个
/** @param {Preset|null} preset */
function mcpLazyServers(preset) {
  return mcp.lazy.filter(server => !preset?.mcp || preset.mcp.includes(server));
}
/** 一个按需给的服务此处可用的几件：旁注（lookup）只要只读的 @param {string} server @param {boolean} [lookup] */
function mcpServerTools(server, lookup = false) {
  const tools = mcp.servers[server]?.tools || [];
  return lookup ? tools.filter(tool => mcpReadOnly(tool, server)) : tools;
}
// 目录：一服务一段，一件一行（名字与说明的头一句）；只读的标出来
/** @param {Preset|null} preset @param {boolean} [lookup] */
function mcpDirectory(preset, lookup = false) {
  return mcpLazyServers(preset)
    .filter(server => mcpServerTools(server, lookup).length)
    .map(server => {
      const state = mcp.servers[server],
        head = [state.server?.title || state.server?.name, state.server?.description].filter(Boolean).join("：");
      const lines = mcpServerTools(server, lookup).map(tool => {
        const first = String(tool.description || tool.title || "")
          .split("\n")[0]
          .trim()
          .slice(0, 60);
        return `- ${tool.name}${mcpReadOnly(tool, server) ? t("（只读）") : ""}${first ? `：${first}` : ""}`;
      });
      return `【${server}】${head}\n${lines.join("\n")}`;
    })
    .join("\n");
}
/** @param {ToolContext} ctx */
function mcpUnknown(server, tool, ctx) {
  const preset = presetOf(ctx.conversation);
  const allowed = mcpLazyServers(preset).filter(name => mcp.servers[name]?.ok && mcpServerTools(name, ctx.lookup).length);
  let known;
  if (allowed.includes(server)) {
    known = t`${server} 有：${mcpServerTools(server, ctx.lookup)
      .map(t => t.name)
      .join("、")}`;
  } else known = t`已接入的服务：${allowed.join("、") || t("无")}`;
  return { ok: false, content: prompt("mcp.unknown", { server, tool, known }), display: "未找到" };
}
// 调一件：服务标了只读的径直跑；其余在「问而后行」里请示一声（配置 autoApprove 里列了的免问），另两档照跑
/**
 * @param {Step} step
 * @param {ToolContext} ctx
 */
async function runMcpTool(step, server, tool, args, ctx) {
  const config = mcpConfigs()[server],
    spec = mcp.servers[server]?.tools?.find(item => item.name === tool);
  // 预设没挑这个服务：照着名字调来的也不跑
  if (!config || !spec || !presetAllows(presetOf(ctx.conversation), /** @type {Tool} */ ({ server }))) {
    return mcpUnknown(server, tool, ctx);
  }
  const readOnlyAtStart = mcpReadOnly(spec, server),
    configAtStart = JSON.stringify(config),
    identityAtStart = mcpToolIdentity(spec);
  step.title ||= spec.title || tool;
  step.code = JSON.stringify(args, null, 2);
  // 守的关口刚批过这一步（见 keepHook）：不再另问
  const ask =
    !step.granted &&
    !mcpReadOnly(spec, server) &&
    commandPolicyOf(ctx.conversation) === "ask" &&
    !(Array.isArray(config.autoApprove) && config.autoApprove.includes(tool));
  if (ask && !(await askApproval(step, ctx))) {
    step.skipped = true;
    return { ok: false, content: prompt("assistant.declined"), display: "" };
  }
  // 审而后行里的写操作：开了审查就交它判（见 03-review.js）；游目的浏览器只审可能把东西带出去的那几样。
  // 写操作带 kind（mcp:服务:工具）：同类外发前面审准做过几回，审查据此从严（见 reviewCase）
  if (reviewOn(ctx.conversation)) {
    const stage = server === STAGE_SERVER && config.stage ? stageReviewWhy(tool, args, ctx.conversation) : "",
      // 游目与别的路做同一件事时要记同一个 kind：跳长参网址与 fetch_page 同类，上传、跑代码各归各的
      stageKind =
        tool === "browser_navigate"
          ? { kind: "http-get", label: "网址参数或认证字段往外发" }
          : tool === "browser_file_upload"
            ? { kind: "browser-upload", label: "往网页上传本机文件" }
            : /^browser_(evaluate|run_code_unsafe|webmcp_call)$/.test(tool)
              ? { kind: "browser-code", label: "在网页里跑代码" }
              : null,
      flag =
        server === STAGE_SERVER && config.stage
          ? stage
            ? { why: stage, ...(stageKind || { kind: "", label: "" }) }
            : null
          : !mcpReadOnly(spec, server) && !(Array.isArray(config.autoApprove) && config.autoApprove.includes(tool))
            ? { why: `调外部服务 ${server} 的写操作 ${tool}`, kind: `mcp:${server}:${tool}`, label: `${server} · ${tool}` }
            : null;
    const denied = flag && (await reviewGate(step, server === STAGE_SERVER ? maskedEgressArgs(args, tool) : args, ctx, flag));
    if (denied) return denied;
  }
  // 请示与审查可能等很久；清单已变就不拿旧的准许去调用新定义。
  if (!presetAllows(presetOf(ctx.conversation), /** @type {Tool} */ ({ server }))) return mcpUnknown(server, tool, ctx);
  const current = mcp.servers[server]?.tools?.find(item => item.name === tool);
  if (
    !current ||
    JSON.stringify(mcpConfigs()[server]) !== configAtStart ||
    mcpToolIdentity(current) !== identityAtStart ||
    mcpReadOnly(current, server) !== readOnlyAtStart
  )
    return { ok: false, content: t("MCP 工具定义或配置已变，请刷新后重试。"), display: "工具已变" };
  const expected = JSON.stringify([spec.name, spec.inputSchema]);
  const data = await bridge("/api/mcp/call", { server, config, tool, arguments: args, timeout: config.timeout, expected }, ctx.signal)
    .catch(error => {
      // 桥接按当前清单拒绝了旧工具：让下一问重新拉清单，不持续展示过期工具。
      if (error.data?.toolsChanged) mcp.key = "";
      throw error;
    })
    .finally(stageWatch(tool, args, ctx.conversation?.id, server));
  // 服务说工具变了：下一问前重拉
  if (data.toolsChanged) mcp.key = "";
  const { names, images } = await mcpResultImages(step, data.result),
    text = mcpResultText(data.result, names) + stageResultNote(tool, args, data.result, server);
  step.output = trimOutput(text);
  return {
    ok: !data.result.isError,
    content: text,
    display: data.result.isError ? "出错" : images.length ? `${images.length} 幅画面` : `${text.length} 字`,
    ...(images.length ? { images } : {})
  };
}
// 浏览器类的结果：下载存到了哪，记进游目的下载签；执事若把视口定死了，补一句——不然它下回测完照样拿 setViewportSize「还原」，游目上下留白
/** @param {string} tool @param {Record<string, any>} args */
function stageResultNote(tool, args, result, server = stageServer()) {
  if (!/^browser_/.test(tool)) return "";
  const said = (result.content || []).map((/** @type {any} */ item) => (item.type === "text" ? item.text : "")).join("\n");
  for (const [, name, path] of said.matchAll(/- Downloaded file (.+?) to "(.+?)"/g)) stageNoteDownload(name, path);
  const pins = tool === "browser_resize" || (tool === "browser_run_code_unsafe" && /setViewportSize\s*\(/.test(String(args.code || "")));
  if (!pins || result.isError) return "";
  if (server === stageServer() && tool === "browser_resize") stageMarkExecutorPinned();
  return `\n\n${prompt("mcp.stagePinned")}`;
}
// 结果里的图（游目截的画面之类）：原件照附件存，挂在这一步上，步骤卡里画缩略、点开即看；data: 地址交回轮次循环，随工具结果给模型看（见 attachToolImages）。
// 名字取服务自己报的文件名（Playwright 截图会说存成了 page-….png，模型多半照它写）；回复里引这个名字，正文就画出这幅（见 renderReplyShots）
/** @param {Step} step */
async function mcpResultImages(step, result) {
  const images = (result.content || []).filter(item => item.type === "image" && item.data),
    said = (result.content || [])
      .filter(item => item.type === "text")
      .map(item => item.text)
      .join("\n")
      .match(/[^\\/\s'"`(]+\.(?:png|jpe?g|webp|gif)\b/i)?.[0];
  const stored = await Promise.all(
    images.map(async (item, i) => {
      const mime = String(item.mimeType || "image/png"),
        data = `data:${mime};base64,${item.data}`,
        meta = {
          id: uid(),
          kind: /** @type {const} */ ("image"),
          name:
            images.length === 1 && said
              ? said
              : t`画面-${step.id.slice(-6)}${images.length > 1 ? `-${i + 1}` : ""}.${mime.split("/")[1]?.replace("jpeg", "jpg") || "png"}`,
          mime,
          size: Math.round(item.data.length * 0.75),
          modifiedAt: Date.now()
        };
      await putAttachment({ ...meta, data }).catch(() => {});
      return { meta, data };
    })
  );
  if (stored.length) step.attachments = stored.map(item => item.meta);
  return { names: stored.map(item => item.meta.name), images: stored.map(item => item.data) };
}
// 请示条：哪个服务的哪件工具、带什么参数；按钮与指令的请示同一套（径行即此对话此后不再问）
/** @param {Step} step */
function mcpApprovalHtml(step) {
  const where = step.name === "mcp_call" ? step.title : `${toolLabel(step.name)} · ${step.title}`;
  return `<div class="approval-head"><span class="seal approval-seal" aria-hidden="true">${t(`问`)}</span><span class="approval-title">${t`MCP 请示 · ${escapeHtml(where)}`}</span><span class="approval-hint" title="${t(`输入框留空时，Enter 即运行`)}">${t(`Enter 运行`)}</span></div><pre class="approval-cmd">${escapeHtml(step.code || "{}")}</pre><div class="approval-actions"><button type="button" data-approve="run">${t(`运行`)}</button><button type="button" data-approve="skip">${t(`跳过`)}</button><button type="button" data-approve="auto" title="${t(`径行：此对话中后续调用不再询问`)}">${t(`径行`)}</button></div>`;
}
// 结果的几种内容合成一段文字：文本照录；图片、音频、资源只写一行说明（不把 base64 塞给模型）；只有结构化结果的给 JSON
function mcpResultText(result, names = []) {
  let shot = 0;
  const parts = (result.content || []).map(item =>
    item.type === "text"
      ? item.text
      : item.type === "image"
        ? t`[图片「${names[shot++] || item.mimeType}」，附在工具结果之后；回复里写 ![](${names[shot - 1] || t("文件名")}) 即给用户看]`
        : item.type === "audio"
          ? t`[音频 ${item.mimeType}，约 ${formatFileSize(Math.round(item.data.length * 0.75))}，未随结果转交]`
          : item.type === "resource_link"
            ? t`[资源 ${item.name || ""} ${item.uri}]`
            : item.type === "resource"
              ? (item.resource.text ?? t`[资源 ${item.resource.uri}（${item.resource.mimeType || t("二进制")}）]`)
              : JSON.stringify(item)
  );
  if (result.structuredContent !== undefined) {
    const compact = JSON.stringify(result.structuredContent);
    const duplicate = (result.content || []).some(item => {
      if (item.type !== "text") return false;
      try {
        return JSON.stringify(JSON.parse(item.text)) === compact;
      } catch {
        return false;
      }
    });
    if (!duplicate) parts.push(JSON.stringify(result.structuredContent, null, 2));
  }
  return parts.join("\n\n") || t("（无输出）");
}
// 设置里那份 MCP 配置也在模型手里：能看、能改——与设置页改的是同一份 store.settings.mcpServers，存在 配置.json，
// 合并规矩照旧。这一栏写的是命令与参数，本机服务由桥接直接起进程、不经指令沙箱：问而后行照 run_command 的尺子先请示，
// 审而后行交审查（见 03-review.js 的 reviewFlag）；径行不问。密钥只遮不拦——模型本就能经游目自己登录取得，
// 遮着只为防网页里的一句话诱它带走（与宽档不拦读密钥同一条取舍）
const MCP_CONFIG_WAIT = 20000;
defineTool({
  name: "mcp_config",
  group: "work",
  label: "MCP",
  mainOnly: true,
  sideEffect: true,
  approval: mcpApprovalHtml,
  digest: true,
  async run(step, args, ctx) {
    const patch = args.servers && typeof args.servers === "object" && !Array.isArray(args.servers) ? args.servers : null,
      names = list => [...new Set((Array.isArray(list) ? list : []).map(name => String(name).trim()).filter(Boolean))],
      remove = names(args.remove),
      reconnect = names(args.reconnect),
      reveal = args.reveal === true,
      writes = !!patch || remove.length > 0,
      touched = [...new Set([...remove, ...Object.keys(patch || {})])];
    step.title = writes ? t`改 ${touched.join("、")}` : reconnect.length ? t`重连 ${reconnect.join("、")}` : t`MCP 服务`;
    // 问而后行：写这一栏要起本机进程，照 run_command 的尺子先问一声（守的关口刚批过这一步的不再问）
    if (writes && !step.granted && commandPolicyOf(ctx.conversation) === "ask") {
      step.code = mcpChangePreview(patch, remove);
      if (!(await askApproval(step, ctx))) {
        step.skipped = true;
        return { ok: false, content: prompt("assistant.declined"), display: "" };
      }
    }
    const notes = [];
    if (writes) {
      const current = mcpUserConfigs(),
        next = { ...current };
      for (const name of remove) {
        if (name in next) delete next[name];
        else notes.push(t`没有名为「${name}」的服务，这一条没删`);
      }
      for (const [name, one] of Object.entries(patch || {})) {
        if (!name.trim() || ["__proto__", "constructor", "prototype"].includes(name))
          return { ok: false, content: t`服务名「${name}」不可用`, display: "未改" };
        next[name] = mcpPatchConfig(next[name], one);
      }
      let servers;
      try {
        servers = mcpValidateServers(next, current);
      } catch (error) {
        return { ok: false, content: String(error.message || error), display: "未改" };
      }
      step.code = mcpChangePreview(patch, remove);
      syncPresetMcpReferences(current, servers);
      store.settings.mcpServers = servers;
      saveStore();
      for (const name of touched) delete mcp.servers[name];
      renderMcpStatus();
      // 落盘与记忆同一套：写不成（桥接不在、超时）照实说，别让「本页已改」当成「已经存住」
      if (!(await flushConfig())) notes.push(t("本页已改，还没写进存储目录（会自动重试）"));
    }
    const restart = [...new Set([...touched, ...reconnect])].filter(name => name in mcpActiveConfigs());
    if (writes || restart.length) {
      // 冷启动一个 npx 服务要好一阵：等一个短窗口，没连上就照当时的模样回报，连上后下一问自然有它的工具
      let timer;
      const ready = await Promise.race([
        mcpReady(restart).then(() => true),
        new Promise(resolve => (timer = setTimeout(() => resolve(false), MCP_CONFIG_WAIT)))
      ]);
      clearTimeout(timer);
      if (!ready) notes.push(t`服务还在连接，连上后下一问才有它的工具`);
    }
    const text = mcpConfigReport(reveal);
    // 行迹里留的那份总把密钥遮上：要看原文是这一步的事，不必连对话记录里也多一份
    step.output = trimOutput(reveal ? mcpConfigReport(false) : text);
    return {
      ok: true,
      content: [...notes, text].filter(Boolean).join("\n\n"),
      display: `${Object.keys(mcpUserConfigs()).length} 个服务`
    };
  }
});
// 交给模型的那份清单：一个服务一段，状态一行、配置一段。密钥遮着（reveal 才露）；遮着的那份原样送回来即沿用原值
// （见 mcpUnmask），所以看完照着改，不会把密钥弄丢
function mcpConfigReport(reveal = false) {
  const configs = mcpUserConfigs(),
    list = Object.keys(configs);
  if (!list.length)
    return t`尚未接入任何服务。写法：{ "名字": { "command": "npx", "args": ["-y", "@某/mcp-server"], "env": { "API_KEY": "…" } } }，或 { "名字": { "url": "https://…/mcp", "headers": { "Authorization": "Bearer …" } } }`;
  const parts = list.map(name => {
    const config = configs[name],
      state = mcp.servers[name],
      status = config.disabled
        ? t("停用")
        : !state || state.pending
          ? t("未连")
          : state.ok
            ? t`已连接 · ${state.tools.length} 件工具${mcp.lazy.includes(name) ? t("（按需给）") : ""}`
            : t`连接失败：${state.error}`;
    return `【${name}】${config.command ? t("本机") : t("远端")} · ${status}\n${JSON.stringify(mcpReportMask(config, reveal), null, 2)}`;
  });
  // 游目是随设置开合的内置服务，不在这份配置里；开着就说一句，免得模型去找它
  if (mcp.servers[STAGE_SERVER]) parts.push(t`【游目】在设置 → 游目里开合，不在这份配置里`);
  return parts.join("\n\n");
}
// 请示条与行迹里给人看的那段：要添改的、要删的；密钥遮着
function mcpChangePreview(patch, remove) {
  const masked = patch
    ? Object.fromEntries(
        Object.entries(patch).map(([name, config]) => [name, mcpReportMask(config && typeof config === "object" ? config : {}, false)])
      )
    : null;
  return JSON.stringify({ ...(masked ? { servers: masked } : {}), ...(remove.length ? { remove } : {}) }, null, 2);
}
// 交审查的那份参数：同上，env / headers 里像密钥的值遮住，别把它们送去审查模型那里
function mcpMaskedArgs(args) {
  if (!args?.servers || typeof args.servers !== "object") return args;
  return {
    ...args,
    servers: Object.fromEntries(
      Object.entries(args.servers).map(([name, config]) => [name, mcpReportMask(config && typeof config === "object" ? config : {}, false)])
    )
  };
}
// 系统提示只带用户在设置里明确写的 MCP note。服务端握手返回的 instructions 是不可信外部数据，
// 不能经 mcp.hint 晋升为系统指令；工具自己的描述仍可作为低信任的工具元数据交给模型。
/** @param {Set<string>} names @param {Preset|null} preset */
function mcpHintVars(names, preset) {
  const lazy = names.has("mcp_call") ? mcpLazyServers(preset) : [],
    configs = mcpConfigs(),
    usage = server => String(configs[server]?.note || "").trim();
  const servers = Object.entries(mcp.servers).filter(
    ([server, state]) =>
      state.ok &&
      usage(server) &&
      (mcp.lazy.includes(server) ? lazy.includes(server) : [...TOOLS.values()].some(tool => tool.server === server && names.has(tool.name)))
  );
  return servers.length ? { servers: servers.map(([server, state]) => `【${server}】${usage(server)}`).join("\n") } : null;
}
