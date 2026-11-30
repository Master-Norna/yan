// MCP：设置里接三个假服务——local（stdio，两件，逐件给）、big（stdio，四十二件，按需给）、web（可流式 HTTP，write_note 会写、要请示）。
// 一问里全用上，看工具怎么交给模型、调用结果、请示、出错；再看设置页的状态、停用与配置校验
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connect, check, sleep, PAGE } from "./lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)),
  FAKE = path.join(HERE, "fake-mcp.mjs"),
  HTTP_PORT = 8795,
  SSE_PORT = 8794;
// macOS 不备环境包，环境页是系统工具卡、工具包区块隐藏
const MAC = process.platform === "darwin";
const web = spawn(process.execPath, [FAKE, "--http", String(HTTP_PORT)], { stdio: "ignore" }),
  old = spawn(process.execPath, [FAKE, "--sse", String(SSE_PORT)], { stdio: "ignore" });
process.on("exit", () => (web.kill(), old.kill()));

const { send, evalJs, waitFor, shot, close } = await connect();
const seed = {
  version: 4,
  settings: {
    name: "测",
    theme: "light",
    inkMotion: "off",
    activeProfileId: "p1",
    autoTitle: false,
    commandPolicyDefault: "ask",
    mcpServers: {
      // 测试服务是本地受信 fixture：显式标白查询工具，不能信任其自报的 readOnlyHint。
      local: { command: process.execPath, args: [FAKE], readOnlyTools: ["echo"] },
      big: {
        command: process.execPath,
        args: [FAKE, "--many"],
        load: "lazy",
        readOnlyTools: ["echo", ...Array.from({ length: 40 }, (_, i) => `tool_${String(i).padStart(2, "0")}`)]
      },
      web: { url: `http://127.0.0.1:${HTTP_PORT}/mcp`, note: "USER-NOTE-WEB", readOnlyTools: ["echo"] }
    }
  },
  profiles: [
    {
      id: "p1",
      source: "custom",
      name: "假模型",
      model: "fake",
      baseUrl: "http://127.0.0.1:8798/v1",
      apiKey: "k",
      temperature: 0.7,
      maxTokens: 8192,
      quota: "",
      usedTokens: 0,
      systemPrompt: ""
    }
  ],
  conversations: [],
  library: [],
  drafts: {}
};
await send("Page.navigate", { url: PAGE + "preview.html" });
await sleep(600);
await evalJs(`localStorage.setItem("yan-chat-v1", ${JSON.stringify(JSON.stringify(seed))}); true`);
await send("Page.navigate", { url: PAGE });
await sleep(1500);
const lastAssistant = `[...document.querySelectorAll('#messages .message.assistant')].at(-1)`;
await evalJs(
  `document.querySelector("#welcomeInput").value = "MCPTEST 试试"; document.querySelector("#welcomeInput").dispatchEvent(new Event("input")); document.querySelector("#welcome .send-trigger").click(); true`
);
// 会写的那件在「问而后行」下请示：请示条浮出，写明服务与工具
await waitFor(`!!document.querySelector('#approvalBar:not(.hidden) [data-approve="run"]')`, 60000);
const bar = await evalJs(`document.querySelector("#approvalBar").textContent`);
check("a writing MCP tool asks first under 问而后行, naming server and tool", /web/.test(bar) && /write_note/.test(bar), bar.slice(0, 200));
await evalJs(`document.querySelector('#approvalBar [data-approve="run"]').click(); true`);
await waitFor(`${lastAssistant}?.dataset.status === "complete"`, 60000);

const reply = await evalJs(`${lastAssistant}.textContent`);
check("untrusted server instructions never enter the system prompt", /hint:false/.test(reply), reply.slice(0, 300));
check("the user's note for a server rides along too, under that server", /note:true/.test(reply), reply.slice(0, 300));
check(
  "small servers are handed over tool by tool; the big one only as a directory",
  /inline:mcp__local__echo,mcp__local__write_note,mcp__web__echo,mcp__web__write_note\|/.test(reply) &&
    /lazy:true/.test(reply) &&
    /dir:true/.test(reply),
  reply.slice(0, 300)
);
check("an inline stdio tool runs and its text comes back", /回声：你好/.test(reply), reply);
const described = await evalJs(`__yanState().conversations[0].messages.at(-1).steps[1].output`);
check("mcp_describe returns the schema of the asked tool", /## tool_07（只读）[\s\S]*参数：\{/.test(described), described.slice(0, 200));
check('mcp_call checks arguments against the target\'s schema ("7" → 7) and returns structured content', /"n": ?7/.test(reply), reply);
check("mcp_call on an unknown tool lists what the server has", /没有这件工具：big \/ nope.*tool_00/.test(reply), reply);
check("the HTTP server's writing tool runs after approval (reply read from an event stream)", /已记：记下/.test(reply), reply);

const steps = await evalJs(`JSON.stringify(__yanState().conversations[0].messages.at(-1).steps.map(s => [s.name, s.status, s.title]))`);
const trail = await evalJs(`[...${lastAssistant}.querySelectorAll(".tool-label")].map(n => n.textContent.trim()).join(",")`);
check(
  "trail: inline tools are labelled by server, the lazy pair as MCP; the unknown call failed",
  /local,MCP,MCP,MCP,web/.test(trail) && /"mcp_call","error","big · nope"/.test(steps),
  `${trail} ${steps}`
);

// 旁注也用得上按需给的那一对：目录只列只读的，只读的照调，会写的不调（也不请示）
await evalJs(`${lastAssistant}.querySelector('[data-action="note"]').click(); true`);
await waitFor(`!!document.querySelector("#sideMessages [data-side-new]")`, 5000);
await evalJs(`getSelection().removeAllRanges(); document.querySelector("#sideMessages [data-side-new]").click(); true`);
await waitFor(
  `document.querySelector("#sidePanel").dataset.mode === "thread" && !!document.querySelector('#sideMessages [data-message="__empty"]')`,
  5000
);
await evalJs(`document.querySelector("#sideInput").value = "SIDEMCP 看看"; document.querySelector("#sideSend").click(); true`);
await waitFor(`[...document.querySelectorAll('#sideMessages .message.assistant')].at(-1)?.dataset.status === "complete"`, 60000);
const side = await evalJs(`[...document.querySelectorAll('#sideMessages .message.assistant .markdown')].at(-1).textContent.trim()`);
check(
  "a side note gets the lazy MCP pair with only read-only tools listed; the read-only call runs, the writing one is refused",
  /lazy:true\|dirRead:true\|dirWrite:false\|/.test(side) && /"n": ?3/.test(side) && /旁注只查不改/.test(side) && !/已记/.test(side),
  side.slice(0, 300)
);
check("the refused call did not raise an approval", await evalJs(`document.querySelector("#approvalBar").classList.contains("hidden")`));
await evalJs(`document.querySelector("#sideClose").click(); true`);
await sleep(200);

// 设置 → MCP：一服务一张卡；停用、表单新增、以 JSON 改（密钥遮着、原样存回沿用原值）、粘错了的不收、旧式 SSE 自动退回
const card = name => `document.querySelector('#mcpList [data-mcp="${name}"]')`;
const setJson = text => `document.querySelector("#mcpConfig").value = ${text}; document.querySelector("#mcpJsonSave").click(); true`;
await evalJs(`document.querySelector("#openSettings").click(); true`);
await waitFor(`!document.querySelector("#settingsModal").classList.contains("hidden")`);
await evalJs(`document.querySelector('.tab-btn[data-tab="mcp"]').click(); true`);
await waitFor(`document.querySelectorAll("#mcpList [data-mcp]").length === 3`);
const rows = await evalJs(`[...document.querySelectorAll("#mcpList [data-mcp] .card-head")].map(r => r.textContent).join(" | ")`);
check(
  "each server is a card with its tool count and how it is handed over",
  /local本机2 件工具 · 逐件给/.test(rows) && /big本机42 件工具 · 按需给/.test(rows) && /web远端2 件工具 · 逐件给/.test(rows),
  rows
);
await evalJs(`${card("local")}.querySelector('[data-mcp-action="toggle"]').click(); true`);
await waitFor(`/已停用/.test(${card("local")}.textContent)`);
check("disabling a server is written into its config", await evalJs(`__yanState().settings.mcpServers.local.disabled === true`));
// 表单新增：本机程序，命令与参数一行一个
await evalJs(`document.querySelector("#mcpAdd").click(); true`);
await evalJs(
  `(f => { f.querySelector('[data-f="name"]').value = "formed"; f.querySelector('[data-f="command"]').value = ${JSON.stringify(process.execPath)}; f.querySelector('[data-f="args"]').value = ${JSON.stringify(FAKE)}; f.querySelector('[data-f="env"]').value = "API_TOKEN=tok-XYZ\\nLEVEL=info"; f.querySelector('[data-mcp-form="save"]').click(); })(document.querySelector('#mcpList [data-mcp-edit=""]')); true`
);
await waitFor(`/2 件工具/.test(${card("formed")}?.textContent || "")`, 30000);
check(
  "a server added through the form is saved and connected",
  await evalJs(`(c => c.command && c.args.length === 1 && c.env.API_TOKEN === "tok-XYZ")(__yanState().settings.mcpServers.formed)`)
);
// JSON：像密钥的值遮着；原样存回，原值不丢
await evalJs(`document.querySelector("#mcpJson").click(); true`);
const shown = await evalJs(`document.querySelector("#mcpConfig").value`);
check(
  "secrets are masked in the JSON editor, other values shown",
  !/tok-XYZ/.test(shown) && /已隐藏/.test(shown) && /"LEVEL": "info"/.test(shown),
  shown.slice(0, 300)
);
await evalJs(`document.querySelector("#mcpJsonSave").click(); true`);
await sleep(300);
check(
  "saving the masked JSON keeps the original secret",
  await evalJs(`__yanState().settings.mcpServers.formed.env.API_TOKEN === "tok-XYZ"`)
);
await evalJs(setJson(`'{"mcpServers": {"bad": {"args": []}}}'`));
const error = await evalJs(`document.querySelector("#mcpError").textContent`);
check("a config without command or url is refused with a reason", /bad.*command.*url/.test(error), error);
// 粘进来的若只是里面那一层（不带 mcpServers 外壳）也收
await evalJs(setJson(`JSON.stringify({ solo: { command: ${JSON.stringify(process.execPath)}, args: [${JSON.stringify(FAKE)}] } })`));
await waitFor(`/2 件工具/.test(${card("solo")}?.textContent || "")`, 30000);
check("a bare server map (no mcpServers wrapper) is accepted and connected", true);
// 只写了 url 的旧式 SSE 服务：新式握手被拒（405），自动退回 SSE 再连
await evalJs(setJson(`JSON.stringify({ legacy: { url: "http://127.0.0.1:${SSE_PORT}/sse" } })`));
await waitFor(`/2 件工具|连不上/.test(${card("legacy")}?.textContent || "")`, 30000);
const legacy = await evalJs(`${card("legacy")}.textContent`);
check("a url-only legacy SSE server is reached by falling back from streamable HTTP", /2 件工具/.test(legacy), legacy);
// 删除先确认；取消不改配置、不冲掉表单里没保存的字，确认后才移除
await evalJs(`${card("legacy")}.querySelector('[data-mcp-action="edit"]').click(); true`);
const beforeDelete = await evalJs(`JSON.stringify(__yanState().settings.mcpServers)`);
await evalJs(
  `document.querySelector('[data-mcp-edit="legacy"] [data-f="note"]').value = "尚未保存的说明"; document.querySelector('[data-mcp-form="delete"]').click(); true`
);
const deleteConfirm = await evalJs(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
check(
  "deleting an MCP server asks first and names the saved server",
  deleteConfirm && (await evalJs(`document.querySelector("#confirmTitle").textContent.includes("legacy")`))
);
check(
  "the server config is unchanged while confirmation is pending",
  (await evalJs(`JSON.stringify(__yanState().settings.mcpServers)`)) === beforeDelete
);
if (deleteConfirm) {
  await shot("mcp-delete-confirm.png");
  await evalJs(`document.querySelector("#confirmCancel").click(); true`);
  check(
    "canceling deletion keeps the config and unsaved form text",
    (await evalJs(`JSON.stringify(__yanState().settings.mcpServers)`)) === beforeDelete &&
      (await evalJs(`document.querySelector('[data-mcp-edit="legacy"] [data-f="note"]')?.value === "尚未保存的说明"`))
  );
  await evalJs(`document.querySelector('[data-mcp-form="delete"]').click(); true`);
  await waitFor(`!document.querySelector("#confirmModal").classList.contains("hidden")`);
  await evalJs(`document.querySelector("#confirmOk").click(); true`);
  await waitFor(`!__yanState().settings.mcpServers.legacy && !document.querySelector('[data-mcp-edit="legacy"]')`);
  check("confirming deletion removes the server from settings and the cards", await evalJs(`!${card("legacy")}`));
}
// 环境页：列出工具包，Python 是底、勾着且不能取消；点一张就记进设置
await evalJs(`document.querySelector('.tab-btn[data-tab="env"]').click(); true`);
await waitFor(`document.querySelectorAll("#envPacks [data-env-pack]").length > 3`, 15000);
const envPage = await evalJs(
  `({ base: document.querySelector('[data-env-pack="python"]').getAttribute("aria-disabled"), status: document.querySelector("#envStatus .card-name").textContent, managedHidden: document.querySelector("#envManaged").classList.contains("hidden") })`
);
await evalJs(`document.querySelector('[data-env-pack="image"]').click(); true`);
check(
  "env page lists the packs (Python as the fixed base); picking one is saved",
  envPage.base === "true" &&
    (MAC ? envPage.status === "系统工具" && envPage.managedHidden : envPage.status === "尚未准备") &&
    (await evalJs(`__yanState().settings.env.packs.includes("image")`)),
  JSON.stringify(envPage)
);
await close();
process.exit(0);
