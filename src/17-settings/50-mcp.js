// 言 · 设置 → MCP：接入的服务一张卡一个，可新增、就地改、停用、重连、删去；整份配置也能以 JSON 改（通用的 mcpServers 写法，
// 服务说明里给的片段整段粘进来即可）。环境变量与请求头里像密钥的值默认遮住，存的时候还是遮着的就沿用原值；「显示密钥」才露出来。
// 怎么连、怎么交给模型在 15-tools/60-mcp.js 与 server/mcp/
const SECRET_KEY = /key|token|secret|pass|pwd|auth|cookie|credential|session|pat$/i,
  SECRET_MASK = "******（已隐藏）";
/** @type {string|null} 正在改的那张卡：服务名，新增时是 "" */
let mcpEditing = null,
  mcpRevealed = false,
  mcpJsonOpen = false;

function mcpSettingsHtml() {
  return `<div id="mcpPage"><h2>MCP</h2><div id="mcpList" class="card-list">${mcpCardsHtml()}</div><div class="card-foot"><button id="mcpAdd" class="outline-btn" type="button">${t(`＋ 新增服务`)}</button><button id="mcpJson" class="outline-btn" type="button">${mcpJsonOpen ? t("收起 JSON") : t("以 JSON 编辑")}</button></div><div id="mcpJsonBox" class="json-box${mcpJsonOpen ? "" : " hidden"}">${mcpJsonHtml()}</div></div>`;
}
function mcpCardsHtml() {
  const names = Object.keys(mcpUserConfigs());
  const cards = names.map(name => (name === mcpEditing ? mcpFormHtml(name) : mcpCardHtml(name)));
  if (mcpEditing === "") cards.unshift(mcpFormHtml(""));
  return cards.join("") || `<p class="card-note">${t(`尚未接入任何服务`)}</p>`;
}
function mcpCardHtml(name) {
  const config = mcpUserConfigs()[name],
    state = mcp.servers[name];
  const [kind, text] = config.disabled
    ? ["", t("已停用")]
    : !state || state.pending
      ? ["", t("接通中…")]
      : state.ok
        ? [
            "ok",
            t`${state.tools.length} 件工具 · ${mcp.overflow.includes(name) ? t("超限按需") : mcp.lazy.includes(name) ? t("按需给") : t("逐件给")}${state.server?.version ? ` · v${state.server.version}` : ""}`
          ]
        : ["err", t`连接失败：${state.error}`];
  const masked = mcpReportMask(config),
    where = masked.command ? [masked.command, ...(masked.args || [])].join(" ") : masked.url;
  const chips = state?.ok
    ? state.tools
        .map(tool => {
          const mark = mcpReadOnly(tool, name) ? `<small>${t("只读")}</small>` : "";
          return `<span>${escapeHtml(tool.name)}${mark}</span>`;
        })
        .join("")
    : "";
  const tools = state?.ok
    ? `<details class="card-more"><summary>${t(`工具`)}</summary><div class="card-chips">${chips}</div></details>`
    : "";
  return `<div class="card" data-mcp="${escapeHtml(name)}"><div class="card-head"><span class="card-name">${escapeHtml(name)}</span><span class="card-tag">${config.command ? t("本机") : t("远端")}</span><span class="card-state ${kind}" title="${escapeHtml(text)}">${escapeHtml(text)}</span><span class="card-actions"><button type="button" class="outline-btn" data-mcp-action="edit">${t(`编辑`)}</button><button type="button" class="outline-btn" data-mcp-action="toggle">${config.disabled ? t("启用") : t("停用")}</button>${config.disabled ? "" : `<button type="button" class="outline-btn" data-mcp-action="restart">${t(`重连`)}</button>`}</span></div><div class="card-sub" title="${escapeHtml(where)}">${escapeHtml(where)}</div>${tools}</div>`;
}
// 就地改的表单：本机与远端两种接法各有几栏；键值对一行一个；配置里表单不认得的字段原样留着
function mcpFormHtml(name) {
  const config = mcpMask(mcpUserConfigs()[name] || { command: "" }),
    local = mcpFormKind === "remote" ? false : mcpFormKind === "local" ? true : !config.url;
  const pairs = (object, sep) =>
    Object.entries(object || {})
      .map(([key, value]) => `${key}${sep}${value}`)
      .join("\n");
  const field = (label, key, value, hint = "", full = true) =>
    `<label${full ? ' class="profile-full"' : ""}>${label}<input class="field wide" data-f="${key}" value="${escapeHtml(value ?? "")}" placeholder="${escapeHtml(hint)}" spellcheck="false" autocomplete="off"></label>`;
  const area = (label, key, value, hint) =>
    `<label class="profile-full">${label}<textarea class="field wide field-area" data-f="${key}" placeholder="${escapeHtml(hint)}" spellcheck="false">${escapeHtml(value)}</textarea></label>`;
  const load = config.load === "lazy" ? "lazy" : "inline";
  const trustedReadOnly = field(
    t("受信只读工具"),
    "readOnlyTools",
    (config.readOnlyTools || []).join(", "),
    t("仅填确认无副作用的工具名；不信任服务自报的只读")
  );
  return `<div class="card editing" data-mcp-edit="${escapeHtml(name)}"><div class="profile-grid">${field(t("名称"), "name", name, t("如 github"), false)}<div class="profile-cell" role="group" aria-label="${t(`接法`)}">${t(`接法`)}<div class="segmented"><button type="button" data-mcp-kind="local" class="${local ? "active" : ""}">${t(`本机程序`)}</button><button type="button" data-mcp-kind="remote" class="${local ? "" : "active"}">${t(`远端地址`)}</button></div></div>${
    local
      ? `${field(t("命令"), "command", config.command, t("npx、uvx、python，或程序的完整路径"))}${area(t("参数"), "args", (config.args || []).join("\n"), t("一行一个"))}${field(t("工作目录"), "cwd", config.cwd, t("可不填"))}${area(t("环境变量"), "env", pairs(config.env, "="), t("KEY=值，一行一个；令牌多放在这里"))}`
      : `${field(t("地址"), "url", config.url, "https://…/mcp")}${area(t("请求头"), "headers", pairs(config.headers, ": "), t("Authorization: Bearer …，一行一个"))}<label class="check profile-full"><input type="checkbox" data-f="sse"${/sse/i.test(config.type || "") ? " checked" : ""}>${t(`旧式 HTTP+SSE（未勾选时连接失败亦会自动回退）`)}</label>`
  }${field(t("单次最多等（秒）"), "timeout", config.timeout, t("默认 600"), false)}<div class="profile-cell" role="group" aria-label="${t(`交给模型`)}">${t(`交给模型`)}<div class="segmented">${[
    ["inline", t("逐件")],
    ["lazy", t("按需")]
  ]
    .map(([value, label]) => `<button type="button" data-mcp-load="${value}" class="${load === value ? "active" : ""}">${label}</button>`)
    .join(
      ""
    )}</div></div>${field(t("免请示的工具"), "autoApprove", (config.autoApprove || []).join(", "), t("工具名，逗号分隔；要额外免请示的填这里（只读与否只认上一栏）"))}${trustedReadOnly}${area(t("给模型的话"), "note", config.note || "", t("随系统提示交给模型"))}</div><div class="card-form-foot"><button type="button" class="outline-btn" data-mcp-form="save">${t(`保存`)}</button><button type="button" class="outline-btn" data-mcp-form="cancel">${t(`取消`)}</button><button type="button" class="outline-btn" data-mcp-form="reveal">${mcpRevealed ? t("遮住密钥") : t("显示密钥")}</button><span class="card-error"></span>${name ? `<button type="button" class="danger-btn" data-mcp-form="delete">${t(`删除`)}</button>` : ""}</div></div>`;
}
/** @type {"local"|"remote"|null} 表单里切了接法、还没存时记在这里 */
let mcpFormKind = null;
function mcpJsonHtml() {
  const servers = Object.fromEntries(Object.entries(mcpUserConfigs()).map(([name, config]) => [name, mcpMask(config)]));
  return `<div class="json-head"><span>${t(`整份配置 · mcpServers 格式；遮蔽的密钥原样保留即沿用`)}</span><button type="button" class="outline-btn" id="mcpJsonReveal">${mcpRevealed ? t("遮住密钥") : t("显示密钥")}</button></div><textarea id="mcpConfig" class="field field-area json-editor" spellcheck="false" autocomplete="off">${escapeHtml(JSON.stringify({ mcpServers: servers }, null, 2))}</textarea><div class="card-form-foot"><button id="mcpJsonSave" class="outline-btn" type="button">${t(`保存并连接`)}</button><span id="mcpError" class="card-error"></span></div>`;
}
// 环境变量与请求头里像密钥的值遮住（显示密钥、或调用方要原文时不遮）
function mcpMask(config, reveal = mcpRevealed) {
  if (reveal) return config;
  const hide = object =>
    object && Object.fromEntries(Object.entries(object).map(([key, value]) => [key, SECRET_KEY.test(key) && value ? SECRET_MASK : value]));
  return { ...config, ...(config.env ? { env: hide(config.env) } : {}), ...(config.headers ? { headers: hide(config.headers) } : {}) };
}
// URL 中的用户名、密码与常见凭据参数也可能是密钥。只在卡片摘要、模型报告和审查里遮，
// 编辑表单仍是原配置；报告原样送回来时恢复原值，不能把占位当新凭据保存。
function mcpReportUrl(value) {
  try {
    const url = new URL(value);
    let changed = false;
    if (url.username || url.password) {
      if (url.username) url.username = SECRET_MASK;
      if (url.password) url.password = SECRET_MASK;
      changed = true;
    }
    for (const key of new Set(url.searchParams.keys()))
      if (SECRET_KEY.test(key)) {
        const values = url.searchParams.getAll(key);
        url.searchParams.delete(key);
        for (const value of values) url.searchParams.append(key, value ? SECRET_MASK : value);
        changed = true;
      }
    return changed ? url.href : value;
  } catch {
    return value;
  }
}
function mcpReportArgs(args) {
  let nextSecret = false;
  return args.map(arg => {
    if (nextSecret) {
      nextSecret = false;
      if (!arg.startsWith("-")) return SECRET_MASK;
    }
    const flag = arg.match(/^--?([\w-]+)(?:=(.*))?$/);
    if (flag && SECRET_KEY.test(flag[1])) {
      if (flag[2] !== undefined) return arg.slice(0, arg.indexOf("=") + 1) + SECRET_MASK;
      nextSecret = true;
    }
    return mcpReportUrl(arg);
  });
}
function mcpReportMask(config, reveal = false) {
  const masked = mcpMask(config, reveal);
  if (reveal) return masked;
  return {
    ...masked,
    ...(typeof config.url === "string" ? { url: mcpReportUrl(config.url) } : {}),
    ...(Array.isArray(config.args) && config.args.every(arg => typeof arg === "string") ? { args: mcpReportArgs(config.args) } : {})
  };
}
function mcpHasReportMask(value) {
  if (typeof value !== "string") return false;
  if (value.includes(SECRET_MASK)) return true;
  try {
    return decodeURIComponent(value).includes(SECRET_MASK);
  } catch {
    return false;
  }
}
// 显示/遮住只换值、不重画（重画会冲掉在填的）：遮着的换回原值；遮时只遮没改过的原值——新填的遮了就找不回，照旧露着
function mcpSwapSecret(name, part, key, value) {
  const original = mcpUserConfigs()[name]?.[part]?.[key];
  if (mcpRevealed) return value === SECRET_MASK && original !== undefined ? original : value;
  return SECRET_KEY.test(key) && value && value === original ? SECRET_MASK : value;
}
// 表单里的键值对一行一个（env 用「=」、请求头用「: 」）
function mcpSwapLines(area, name, part, sep) {
  if (!area) return;
  area.value = area.value
    .split("\n")
    .map(line => {
      const at = line.indexOf(sep),
        value = line.slice(at + 1).trim(),
        next = at < 0 ? value : mcpSwapSecret(name, part, line.slice(0, at).trim(), value);
      return next === value ? line : `${line.slice(0, at + 1)}${part === "headers" ? " " : ""}${next}`;
    })
    .join("\n");
}
function mcpSwapJson(textarea) {
  const parsed = JSON.parse(textarea.value || "{}"),
    servers = parsed.mcpServers ?? parsed;
  for (const [name, config] of Object.entries(servers || {}))
    for (const part of ["env", "headers"])
      for (const [key, value] of Object.entries(config?.[part] || {}))
        if (typeof value === "string") config[part][key] = mcpSwapSecret(name, part, key, value);
  textarea.value = JSON.stringify(parsed, null, 2);
}
// 存的时候：还是遮着的值换回原来的；原来没有这个值（改了名、新添的键却填了占位）就请用户重填
function mcpUnmask(name, config, previous) {
  // 报告中的遮蔽值只允许原样恢复，避免改地址或重排参数后把旧凭据交给别的目标。
  for (const key of ["url", "args"]) {
    const value = config[key],
      hidden = Array.isArray(value) ? value.some(mcpHasReportMask) : mcpHasReportMask(value);
    if (!hidden) continue;
    const original = previous?.[key],
      expected = key === "url" ? mcpReportUrl(original) : Array.isArray(original) ? mcpReportArgs(original) : null;
    if (JSON.stringify(value) !== JSON.stringify(expected)) {
      throw Error(t`「${name}」的 ${key} 仍是遮蔽占位，原值已不可寻，请重填`);
    }
    config[key] = original;
  }
  for (const part of ["env", "headers"])
    for (const [key, value] of Object.entries(config[part] || {})) {
      if (value !== SECRET_MASK) continue;
      const original = previous?.[part]?.[key];
      if (original === undefined) throw Error(t`「${name}」的 ${key} 仍是遮蔽占位，原值已不可寻，请重填`);
      config[part][key] = original;
    }
  return config;
}
// 连接状态变了：卡片换新，正在改的那张不动
function renderMcpStatus() {
  if (settingsTab !== "mcp" || $("#settingsModal").classList.contains("hidden")) return;
  const list = $("#mcpList"),
    configs = mcpUserConfigs();
  for (const card of list.querySelectorAll("[data-mcp]")) {
    if (Object.hasOwn(configs, card.dataset.mcp)) card.outerHTML = mcpCardHtml(card.dataset.mcp);
    else card.remove();
  }
  if (!list.querySelector("[data-mcp], [data-mcp-edit]")) list.innerHTML = mcpCardsHtml();
}
function renderMcpSettings() {
  $("#mcpList").innerHTML = mcpCardsHtml();
  $("#mcpJsonBox").innerHTML = mcpJsonHtml();
  $("#mcpJsonBox").classList.toggle("hidden", !mcpJsonOpen);
  $("#mcpJson").textContent = mcpJsonOpen ? t("收起 JSON") : t("以 JSON 编辑");
}
// 粘进来的可能是整份 { mcpServers: {…} }，也可能只是里面那一层
function parseMcpConfig(text) {
  const parsed = JSON.parse(text || "{}");
  return mcpValidateServers(parsed.mcpServers ?? parsed, mcpUserConfigs());
}
// 服务配置过一遍：每项要有 command（本机程序）或 url（远端服务）；还是遮蔽占位的密钥换回原值（原值不可寻即报错）。
// 设置页与模型手里的 mcp_config 共用这一段（见 15-tools/60-mcp.js）
function mcpValidateServers(servers, previous) {
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) throw Error(t('应是 { "mcpServers": { 名字: 配置 } }'));
  for (const [name, config] of Object.entries(servers)) {
    // 名字会当键写进配置对象：__proto__ 之类会改原型而不是记一项
    if (!name.trim() || [STAGE_SERVER, "__proto__", "constructor", "prototype"].includes(name)) throw Error(t`服务名「${name}」不可用`);
    if (!config || typeof config !== "object" || Array.isArray(config))
      throw Error(t`「${name}」要有 command（本机程序）或 url（远端服务）`);
    const local = typeof config.command === "string" && !!config.command.trim(),
      remote = typeof config.url === "string" && !!config.url.trim();
    if (local === remote || (config.command !== undefined && !local) || (config.url !== undefined && !remote) || config.stage !== undefined)
      throw Error(t`「${name}」要有 command（本机程序）或 url（远端服务）`);
    if (remote) {
      let url;
      try {
        url = new URL(config.url);
      } catch {
        throw Error(t`「${name}」的 MCP 地址不是有效的网址`);
      }
      if (!["http:", "https:"].includes(url.protocol)) throw Error(t`「${name}」的 MCP 地址须以 http:// 或 https:// 开头`);
    }
    for (const key of ["args", "autoApprove", "readOnlyTools"])
      if (config[key] !== undefined && (!Array.isArray(config[key]) || config[key].some(value => typeof value !== "string")))
        throw Error(t`「${name}」的 ${key} 须是字符串数组`);
    for (const key of ["env", "headers"])
      if (
        config[key] !== undefined &&
        (!config[key] ||
          typeof config[key] !== "object" ||
          Array.isArray(config[key]) ||
          Object.values(config[key]).some(value => typeof value !== "string"))
      )
        throw Error(t`「${name}」的 ${key} 须是「名: 值」的字符串对象`);
    if (config.timeout !== undefined && (typeof config.timeout !== "number" || !Number.isFinite(config.timeout) || config.timeout <= 0))
      throw Error(t`「${name}」的单次最多等须是正数`);
    mcpUnmask(name, config, previous?.[name]);
  }
  return servers;
}
// 改一个服务：给到的键盖过去，没给的照旧；env / headers 按键合并，值给 null 即删去那一个。
// 模型只报一两处改动时，不必把整份配置搬来搬去
function mcpPatchConfig(previous = {}, patch = {}) {
  const out = { ...previous };
  for (const [key, value] of Object.entries(patch && typeof patch === "object" ? patch : {})) {
    if (value === null) {
      delete out[key];
      continue;
    }
    if ((key === "env" || key === "headers") && value && typeof value === "object" && !Array.isArray(value)) {
      const merged = { ...(previous[key] || {}) };
      for (const [name, one] of Object.entries(value)) one === null ? delete merged[name] : (merged[name] = one);
      if (Object.keys(merged).length) out[key] = merged;
      else delete out[key];
      continue;
    }
    out[key] = value;
  }
  return out;
}
// 从表单收一份配置：认得的几栏按表单来，其余字段照旧
function mcpFormConfig(form, previous) {
  const value = key => form.querySelector(`[data-f="${key}"]`)?.value.trim() ?? "";
  const lines = key =>
    value(key)
      .split("\n")
      .map(line => line.trim())
      .filter(Boolean);
  // 一行漏了分隔符：indexOf 得 -1，会存成截掉末字的怪键（GITHUB_TOKEN → {"GITHUB_TOKE": "GITHUB_TOKEN"}），连上了报的错也看不懂；当场说
  const pairs = (key, sep) =>
    Object.fromEntries(
      lines(key)
        .map((line, i) => {
          const at = line.indexOf(sep);
          if (at < 0) throw Error(t`${key === "env" ? t("环境变量") : t("请求头")}第 ${i + 1} 行缺「${sep}」：${line}`);
          return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
        })
        .filter(([k]) => k)
    );
  const { command, args, cwd, env, url, headers, type, transport, timeout, load, autoApprove, readOnlyTools, note, ...rest } =
    previous || {};
  const local = !!form.querySelector('[data-mcp-kind="local"].active');
  /** @type {Record<string, any>} */
  const config = local
    ? {
        command: value("command"),
        ...(lines("args").length ? { args: lines("args") } : {}),
        ...(value("cwd") ? { cwd: value("cwd") } : {}),
        ...(lines("env").length ? { env: pairs("env", "=") } : {})
      }
    : {
        url: value("url"),
        ...(lines("headers").length ? { headers: pairs("headers", ":") } : {}),
        ...(form.querySelector('[data-f="sse"]').checked ? { type: "sse" } : {})
      };
  if (local ? !config.command : !config.url) throw Error(local ? t("请填命令") : t("请填地址"));
  const seconds = Number(value("timeout")),
    chosen = form.querySelector("[data-mcp-load].active").dataset.mcpLoad,
    approve = value("autoApprove")
      .split(/[,，\s]+/)
      .filter(Boolean),
    trusted = value("readOnlyTools")
      .split(/[,，\s]+/)
      .filter(Boolean);
  return {
    ...rest,
    ...config,
    ...(seconds > 0 ? { timeout: seconds } : {}),
    ...(chosen === "lazy" ? { load: chosen } : {}),
    ...(approve.length ? { autoApprove: approve } : {}),
    ...(trusted.length ? { readOnlyTools: trusted } : {}),
    ...(value("note") ? { note: value("note") } : {})
  };
}
// 只迁移明确的改名；JSON 整体替换无从判断改名，按移除处理。全给的 null 不变。
function syncPresetMcpReferences(before, after, renamed = "", replacement = "") {
  for (const preset of store.settings.presets) {
    if (!preset.mcp) continue;
    preset.mcp = [
      ...new Set(
        preset.mcp
          .map(name => (renamed && name === renamed ? replacement : name))
          .filter(name => !Object.hasOwn(before, name) || Object.hasOwn(after, name))
      )
    ];
  }
}
function bindMcpEvents() {
  const commit = (servers, restart = [], renamed = "", replacement = "") => {
    syncPresetMcpReferences(mcpUserConfigs(), servers, renamed, replacement);
    store.settings.mcpServers = servers;
    saveStore();
    for (const name of restart) delete mcp.servers[name];
    renderMcpSettings();
    void mcpReady(restart);
  };
  $("#mcpAdd").addEventListener("click", () => {
    mcpEditing = "";
    mcpFormKind = null;
    renderMcpSettings();
    $('#mcpList [data-f="name"]')?.focus();
  });
  // 只开合，不重画：在改的卡片与框里没存的字都留着
  $("#mcpJson").addEventListener("click", () => {
    mcpJsonOpen = !mcpJsonOpen;
    $("#mcpJsonBox").classList.toggle("hidden", !mcpJsonOpen);
    $("#mcpJsonBox").inert = !mcpJsonOpen;
    $("#mcpJson").textContent = mcpJsonOpen ? t("收起 JSON") : t("以 JSON 编辑");
  });
  // 整页一个委托：设置页每画一回，这一页连同监听一起换新
  $("#mcpPage").addEventListener("click", async event => {
    const target = event.target.closest("button");
    if (!target) return;
    if (target.id === "mcpJsonReveal") {
      try {
        mcpRevealed = !mcpRevealed;
        mcpSwapJson($("#mcpConfig"));
        $("#mcpError").textContent = "";
      } catch {
        mcpRevealed = !mcpRevealed;
        $("#mcpError").textContent = t("JSON 有误，改好再切");
      }
      target.textContent = mcpRevealed ? t("遮住密钥") : t("显示密钥");
      return;
    }
    if (target.id === "mcpJsonSave") {
      try {
        const servers = parseMcpConfig($("#mcpConfig").value);
        mcpEditing = null;
        commit(servers);
      } catch (error) {
        $("#mcpError").textContent = tr(String(error.message || error));
      }
      return;
    }
    const card = target.closest("[data-mcp]");
    if (card && target.dataset.mcpAction) {
      const name = card.dataset.mcp,
        config = mcpUserConfigs()[name];
      if (target.dataset.mcpAction === "edit") {
        mcpEditing = name;
        mcpFormKind = null;
        return renderMcpSettings();
      }
      if (target.dataset.mcpAction === "toggle") {
        if (config.disabled) delete config.disabled;
        else config.disabled = true;
      }
      return commit(mcpUserConfigs(), [name]);
    }
    const form = target.closest("[data-mcp-edit]");
    if (!form) return;
    // 切接法：换一套栏，两套共有的几栏（名称、等多久、交给模型、免请示、给模型的话）已填的留着
    if (target.dataset.mcpKind) {
      mcpFormKind = /** @type {"local"|"remote"} */ (target.dataset.mcpKind);
      const typed = [...form.querySelectorAll("input[data-f]:not([type=checkbox]), textarea[data-f]")].map(el => [el.dataset.f, el.value]),
        load = form.querySelector("[data-mcp-load].active")?.dataset.mcpLoad;
      form.outerHTML = mcpFormHtml(form.dataset.mcpEdit);
      const fresh = $(`#mcpList [data-mcp-edit="${CSS.escape(form.dataset.mcpEdit)}"]`);
      for (const [key, value] of typed) {
        const el = fresh.querySelector(`[data-f="${key}"]`);
        if (el) el.value = value;
      }
      fresh.querySelectorAll("[data-mcp-load]").forEach(b => b.classList.toggle("active", b.dataset.mcpLoad === load));
      return;
    }
    if (target.dataset.mcpLoad) return form.querySelectorAll("[data-mcp-load]").forEach(b => b.classList.toggle("active", b === target));
    const action = target.dataset.mcpForm,
      before = form.dataset.mcpEdit;
    if (action === "cancel") {
      mcpEditing = null;
      return renderMcpSettings();
    }
    if (action === "reveal") {
      mcpRevealed = !mcpRevealed;
      mcpSwapLines(form.querySelector('[data-f="env"]'), before, "env", "=");
      mcpSwapLines(form.querySelector('[data-f="headers"]'), before, "headers", ":");
      target.textContent = mcpRevealed ? t("遮住密钥") : t("显示密钥");
      return;
    }
    if (action === "delete") {
      if (
        !(await askConfirm({
          title: t`删除服务「${before}」？`,
          body: t("该服务将断开连接，配置将被移除。"),
          ok: t("删除")
        })) ||
        !form.isConnected
      )
        return;
      const { [before]: _gone, ...rest } = mcpUserConfigs();
      mcpEditing = null;
      delete mcp.servers[before];
      return commit(rest);
    }
    if (action !== "save") return;
    const error = form.querySelector(".card-error");
    try {
      const name = form.querySelector('[data-f="name"]').value.trim();
      if (!name) throw Error(t("请填名称"));
      if (name !== before && mcpUserConfigs()[name]) throw Error(t`已有名为「${name}」的服务`);
      const config = mcpUnmask(name, mcpFormConfig(form, mcpUserConfigs()[before]), mcpUserConfigs()[before]);
      // 改了名的留在原来的位置
      const servers = before
        ? Object.fromEntries(Object.entries(mcpUserConfigs()).map(([key, value]) => (key === before ? [name, config] : [key, value])))
        : { ...mcpUserConfigs(), [name]: config };
      // 只校验这一张卡改的那一条：存量里旧格式的 env / 同时写了 command 与 url 的条目，不该挡住别处的保存。
      const validated = mcpValidateServers({ [name]: config }, mcpUserConfigs());
      mcpEditing = null;
      delete mcp.servers[before];
      commit({ ...servers, [name]: validated[name] }, [name], before, name);
    } catch (problem) {
      error.textContent = tr(String(problem.message || problem));
    }
  });
}
