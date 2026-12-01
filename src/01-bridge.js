// 言 · 桥接客户端：接上本机桥接、总线、调桥接的口子
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
// 言离不开本机桥接（模型转发、存储、工具都在它那头）：页面与桥接说话只经这一段——接上（connectBridge）、
// 长请求走总线（bridgeFetch，交回与 fetch 一样的 Response）、短请求要 JSON（bridge）、读桥接回的报错（describeResponseError）
// 桥接的引导信息（版本、存储根、目录、平台、shell）；notice 是页面自己写的桥接状态提示，在设置 → 模型顶部显示
let bootstrap = { notice: "" };
let bootBundle = "";
// 页面是不是桥接自己开的（http://127.0.0.1:端口）：是的话桥接一定在，探测失败多半只是首次加载时被大文件挤慢了，该多等、多试
function servedByBridge() {
  return /^https?:$/.test(location.protocol) && /^(127\.0\.0\.1|localhost)$/i.test(location.hostname);
}
async function connectBridge() {
  // 从文件直接打开的页面不接桥接：它的浏览器存储与桥接页面分开，常是很久以前的旧记录，接上就可能把它当正本写回 配置.json
  //（VS Code 内置浏览器里曾这样整份冲掉过配置）。桥接那头也不认来源为 null 的请求，这里再守一道，不依赖浏览器发什么头
  if (location.protocol === "file:") return false;
  try {
    // 首次打开时浏览器还在拉 vendor 里的几个大文件，引导请求排在后面，要给足时间
    const response = await fetch("/api/bootstrap", { signal: AbortSignal.timeout(servedByBridge() ? 8000 : 1400) });
    if (!response.ok || !(response.headers.get("content-type") || "").includes("application/json")) return false;
    const next = await response.json();
    bootstrap = next;
    if (!bootBundle && typeof next.bundle === "string") bootBundle = next.bundle;
    if (next.stale) toast(t("本机桥接已更新，请关闭桥接窗口后重新运行 start.cmd"), 8000);
    return true;
  } catch {
    return false;
  }
}
// 桥接重启并重连后，页面脚本可能还是旧版（例如候的确认契约变了而旧页未刷新）：
// 只探一次引导信息，不替换 bootstrap.store 引用，免得打断在途的 storeBridge 校验
async function checkBridgeReconnect() {
  if (location.protocol === "file:") return;
  try {
    const response = await fetch("/api/bootstrap", { signal: AbortSignal.timeout(servedByBridge() ? 8000 : 1400) });
    if (!response.ok || !(response.headers.get("content-type") || "").includes("application/json")) return;
    const next = await response.json();
    if (next.stale) toast(t("本机桥接已更新，请关闭桥接窗口后重新运行 start.cmd"), 8000);
    else if (bootBundle && typeof next.bundle === "string" && next.bundle && next.bundle !== bootBundle)
      toast(t("页面脚本已更新，请刷新页面"), 8000);
  } catch {}
}
// 言离不开本机桥接（模型转发、存储、工具都在它那头）：接上了才开张。接不上就只挂一句「请先运行 start.cmd」，每隔几秒再探。
// 桥接开的页面就在桥接自己的地址上，换了 YAN_PORT 也写得对；别处打开的不知道端口，留 index.html 里写的默认地址
async function awaitBridge() {
  while (!(await connectBridge())) {
    document.documentElement.dataset.bridge = "waiting";
    if (servedByBridge()) $("#bridgeGateUrl").textContent = location.origin;
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  delete document.documentElement.dataset.bridge;
}
// 总线：长请求（模型流、工具、指令）不再各占一条浏览器连接，响应都从这一页的一条事件流回来（桥接那头见 server/bus.js）。
// 浏览器对同一个 host:port 只开 6 条连接，几段对话连同帮手一起跑，长请求一多，存配置、建目录这类短请求就排队排到超时。
// bridgeFetch 与 fetch 一样交回 Response：接的人照旧读 ok、status、headers、body，不知道底下走的是总线。
// 总线没接通（连不上事件流的环境、桥接刚重启、同一浏览器已开满五处言）就直接 fetch，功能一样，只是回到一请求一连接
/** @type {EventSource|null} */
let busSource = null,
  busOpen = false,
  busTried = false;
const busJobs = new Map(),
  busWaiters = [];
function busConnect() {
  if (busSource) return;
  busOpen = busTried = false;
  if (typeof EventSource !== "function") return;
  busSource = new EventSource(`/api/bus?page=${encodeURIComponent(PAGE_ID)}`);
  const settle = open => {
    busOpen = open;
    busTried = true;
    for (const resolve of busWaiters.splice(0)) resolve(open);
  };
  let dropped = false;
  busSource.onopen = () => {
    settle(true);
    // 断过又接上：断着的那会儿存的只进了浏览器，与目录再对一次（见 resyncWithDisk）
    if (dropped) {
      void checkBridgeReconnect();
      resyncWithDisk();
    }
    dropped = false;
  };
  // 流断了（桥接重启、关了）：在途的一律按连不上结束，与直接 fetch 时掐线一样；EventSource 自己会重连
  busSource.onerror = () => {
    dropped = true;
    for (const job of [...busJobs.values()]) job.fail(new TypeError("Failed to fetch"));
    settle(false);
  };
  busSource.onmessage = event => {
    const message = JSON.parse(event.data);
    busJobs.get(message.id)?.[message.t](message);
  };
}
function busReady() {
  busConnect();
  // 头一回连给一点时间；连过而没连上的不再等，直接走 fetch
  if (busOpen || !busSource || busTried) return Promise.resolve(busOpen);
  return new Promise(resolve => {
    busWaiters.push(resolve);
    setTimeout(() => resolve(busOpen), 3000);
  });
}
// 读回存着的东西（整个对话目录、几答的行迹、附件原件）：一问即答、回话却可能几十 MB。走总线时回话被切成一段段再包一层 JSON 从事件流回来，
// 页面要拆一回、编成字节、再解一回——开页读对话目录那一下多花三百毫秒。这几样不占连接多久，直接 fetch
const DIRECT_PATHS = new Set(["/api/chats/load", "/api/chats/trail/get", "/api/files/get"]);
/** @returns {Promise<Response>} */
async function bridgeFetch(path, body, signal) {
  const direct = () => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body, signal });
  if (DIRECT_PATHS.has(path)) return direct();
  // 大文件与长对话直接送原请求，避免总线再包一层 JSON、服务端拆开后再复制一整份。
  // 4 Mi 个字符即使全是转义字符，外层 JSON 也小于总线的 32 MiB 上限。
  if (typeof body === "string" && body.length > 4 * 1024 * 1024) return direct();
  if (!(await busReady())) return direct();
  signal?.throwIfAborted();
  // 回话一定读完：不读，浏览器就一直攥着这次请求连同发出去的整段 body（GC 也收不掉）。
  // 长活每三秒存一次整段对话，十几 MB 一份，几小时就把页面撑爆
  const id = uid(),
    post = (to, payload) =>
      fetch(to, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }).then(
        async response => ({ ok: response.ok, status: response.status, data: await response.json().catch(() => ({})) })
      );
  return new Promise((resolve, reject) => {
    const encoder = new TextEncoder();
    /** @type {ReadableStreamDefaultController<Uint8Array>} */
    let stream;
    // 停了（signal 中止，或读的人不读了）：告诉桥接那头作废，接口从 close 事件知道
    let stopped = false;
    const stop = () => {
      if (!busJobs.has(id)) return false;
      stopped = true;
      busJobs.delete(id);
      signal?.removeEventListener("abort", abort);
      void post("/api/bus/cancel", { page: PAGE_ID, id }).catch(() => {});
      return true;
    };
    const stream_ = new ReadableStream({ start: controller => void (stream = controller), cancel: () => void stop() });
    const finish = () => {
      busJobs.delete(id);
      signal?.removeEventListener("abort", abort);
    };
    const job = {
      head: ({ status, headers }) => resolve(new Response([101, 204, 205, 304].includes(status) ? null : stream_, { status, headers })),
      data: ({ text }) => stream.enqueue(encoder.encode(text)),
      end: () => {
        finish();
        stream.close();
      },
      // 桥接那头没写完就断了：与直接 fetch 时连接被掐一样，报网络错误
      drop: () => job.fail(new TypeError("network error")),
      fail: error => {
        finish();
        reject(error);
        try {
          stream.error(error);
        } catch {}
      }
    };
    // 与 fetch 被中止时一样，以 signal 的缘由结束（超时是 TimeoutError，停止是 AbortError）
    const abort = () => stop() && job.fail(signal.reason);
    signal?.addEventListener("abort", abort, { once: true });
    busJobs.set(id, job);
    post("/api/bus/send", { page: PAGE_ID, id, path, body }).then(
      ({ ok, status, data }) => {
        // 若早到的取消未被旧连接接住，登记回执到达后再取消一次。
        if (ok && stopped) void post("/api/bus/cancel", { page: PAGE_ID, id }).catch(() => {});
        if (ok || !busJobs.has(id)) return;
        finish();
        // 桥接那头这一页的流恰好断了：这一次改为直接 fetch
        if (status === 409) return direct().then(resolve, reject);
        reject(Error(data.error || t`请求失败（${status}）`));
      },
      error => job.fail(error)
    );
  });
}
// 给端到端测试直接压总线（见 test/bridge-bus.mjs）
window.__yanBridgeFetch = bridgeFetch;
function bridgeTimedOut(error) {
  return error?.name === "TimeoutError" || /signal timed out/i.test(String(error?.message || error));
}
// 调本机桥接：存储、卷宗、工具都走这一个口子；桥接回的错误是一句话，原样抛出（状态码与回来的内容挂在 status / data 上）
async function bridge(path, payload, signal) {
  return bridgeJson(path, JSON.stringify(payload), signal);
}
// 原件直传（附件、收入卷宗）：头一段是 JSON 的说明，紧跟原件的字节，一个请求送到（桥接那头见 server/http.js 的 receiveUpload）。
// 页面只递一个 Blob，不把原件编成 data: URL、再拼进 JSON——那样一份原件在 JS 堆里要托住几整份，120 MB 起页面就卡死
/** @param {string} path @param {Record<string, any>} head @param {Blob} body @param {AbortSignal} [signal] */
async function bridgeUpload(path, head, body, signal) {
  const json = new TextEncoder().encode(JSON.stringify(head)),
    response = await fetch(`${path}?head=${json.length}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Blob([json, body]),
      signal
    });
  const data = response.ok ? await response.json() : await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(data.error || t`请求失败（${response.status}）`), { status: response.status, data });
  return data;
}
// 手上只有 data: URL 的（模型画的图、MCP 交回的画面、备份与浏览器暂存里的附件）：解成字节交给 bridgeUpload
/** @param {string} dataUrl */
function dataUrlBlob(dataUrl) {
  const text = String(dataUrl || ""),
    head = text.slice(0, text.indexOf(","));
  return new Blob([bytesFromDataUrl(text)], { type: head.slice(5).split(";")[0] || "application/octet-stream" });
}
// 请求体已是 JSON 原文时（整段对话、一答的行迹）直接送：手上的串不必拆成对象再拼回去
async function bridgeJson(path, body, signal) {
  const response = await bridgeFetch(path, body, signal);
  const data = response.ok ? await response.json() : await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(data.error || t`请求失败（${response.status}）`), { status: response.status, data });
  return data;
}

// 桥接没接下请求时回的那句话：桥接一律回 { error }（各家上游的报错样子在桥接那头归一，见 server/model/index.js 的 upstreamError）；
// 不是 JSON 的（桥接之外的什么挡在了中间）取原文开头
async function describeResponseError(response) {
  const raw = await response.text().catch(() => "");
  let error;
  try {
    error = JSON.parse(raw)?.error;
  } catch {
    return raw.trim().slice(0, 300) || t`请求失败（${response.status}）`;
  }
  return (typeof error === "string" && error) || t`请求失败（${response.status}）`;
}
