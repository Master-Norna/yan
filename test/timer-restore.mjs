// 导入备份：备份带不走桥接里的约（约.json 只在存储目录），所以备份里挂着的定时没有跟着回来。
// 开页核对要按对话、步骤、编号三样认约——只凭编号会把本机另一段对话里同号的 t1 挂过来；
// 没回来的那几条标「未恢复」，也不照编号重设（重设会改掉原定的时刻）。
import { connect, check, sleep, PAGE } from "./lib.mjs";

const call = async (url, body) => {
  const res = await fetch(PAGE + url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw Error(`${url}: ${res.status}`);
  return res.json();
};
const stamp = new Date().toISOString(),
  due = Date.now() + 3600 * 1000,
  later = due + 2 * 3600 * 1000;
const step = (id, timer) => ({ id, name: "set_timer", status: "done", title: "等一等", timer }),
  conversation = id => ({
    id,
    title: id,
    createdAt: stamp,
    updatedAt: stamp,
    messages: [
      { id: `u-${id}`, role: "user", content: "等一刻钟后提醒我", timestamp: stamp },
      { id: `a-${id}`, role: "assistant", status: "complete", content: "好。", timestamp: stamp, steps: [] }
    ],
    forks: [],
    threads: []
  });

// 本机已有 timer-a：它的 t1 真在桥接的约簿上（一小时后到，不会在用例里叫）
const set = await call("api/timer/set", { to: "timer-a", step: "s-a", note: "本机的约", due }),
  local = conversation("timer-a");
local.messages[1].steps = [step("s-a", { id: set.id, due: set.due, state: "waiting", created: Date.now() })];
await call("api/chats/save", { savedAt: Date.now(), conversation: local });

const { send, evalJs, waitFor, close } = await connect();
try {
  await send("Page.navigate", { url: PAGE });
  await waitFor(`!!window.__yanState && !!document.querySelector("#importInput")`);
  // 备份里另有一段 timer-b，也挂着同号的 t1、却是另一个时刻
  const incoming = conversation("timer-b");
  incoming.messages[1].steps = [step("s-b", { id: set.id, due: later, state: "waiting", created: Date.now() - 1000 })];
  const backup = await evalJs(`(() => {
    const s = __yanState();
    return JSON.stringify({
      version: s.version,
      settings: s.settings,
      profiles: [],
      conversations: [${JSON.stringify(incoming)}],
      library: [],
      drafts: {},
      memory: s.memory
    });
  })()`);
  await evalJs(`document.querySelector("#openSettings").click(); true`);
  await sleep(300);
  await evalJs(`document.querySelector('#settingsModal [data-tab="general"]').click(); true`);
  await waitFor(`!!document.querySelector("#importData")`);
  await evalJs(`(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([${JSON.stringify(backup)}], "言-备份.json", { type: "application/json" }));
    const input = document.querySelector("#importInput");
    input.files = dt.files;
    input.dispatchEvent(new Event("change"));
    return true;
  })()`);
  await waitFor(`document.querySelector("#toast").textContent.includes("定时未随备份恢复")`, 10000).catch(() => {});
  check("导入结果里说明有几条定时没跟着回来", await evalJs(`document.querySelector("#toast").textContent.includes("定时未随备份恢复")`));
  const imported = await evalJs(`(() => {
    const c = __yanState().conversations.find(c => c.id === "timer-b");
    const s = c?.messages.find(m => m.id === "a-timer-b")?.steps?.[0];
    return { state: s?.timer?.state, due: s?.timer?.due, result: s?.result };
  })()`);
  check("导入的约标成未恢复，不再显示等待中", imported.state === "missing", JSON.stringify(imported));
  check("它的到点时刻仍是备份里的，没有借本机同号的那一条", imported.due === later, JSON.stringify(imported));
  check("那一步照实写着未恢复", String(imported.result).includes("未恢复"), String(imported.result));
  await evalJs(`document.querySelector("#closeSettings").click(); true`);
  await evalJs(`document.querySelector("#clepsydra .clepsydra-btn").click(); true`);
  await waitFor(`document.querySelectorAll("#clepsydra .clepsydra-row").length > 0`, 5000);
  const rows = await evalJs(
    `[...document.querySelectorAll("#clepsydra .clepsydra-row")].map(row => row.dataset.conversation + "/" + row.dataset.step)`
  );
  check("漏壶里只有本机那一条约", rows.length === 1 && rows[0] === "timer-a/s-a", JSON.stringify(rows));

  // 重开页面：核对在开页时跑，原报告就是这里把本机的 t1 挂到了导入的那段对话上
  await send("Page.navigate", { url: PAGE + "?again" });
  await waitFor(`!!window.__yanState && __yanState().conversations.some(c => c.id === "timer-b")`, 15000);
  const after = await evalJs(`(() => {
    const c = __yanState().conversations.find(c => c.id === "timer-b");
    const s = c?.messages.find(m => m.id === "a-timer-b")?.steps?.[0];
    return { state: s?.timer?.state, due: s?.timer?.due };
  })()`);
  check("重开页面也不把本机同号的约挂到导入的那一条上", after.state === "missing" && after.due === later, JSON.stringify(after));
  await evalJs(`document.querySelector("#clepsydra .clepsydra-btn")?.click(); true`);
  await waitFor(`document.querySelectorAll("#clepsydra .clepsydra-row").length > 0`, 5000);
  const again = await evalJs(
    `[...document.querySelectorAll("#clepsydra .clepsydra-row")].map(row => row.dataset.conversation + "/" + row.dataset.step)`
  );
  check("重开之后漏壶里仍只有本机那一条", again.length === 1 && again[0] === "timer-a/s-a", JSON.stringify(again));
} finally {
  await send("Page.navigate", { url: "about:blank" }).catch(() => {});
  close();
}
