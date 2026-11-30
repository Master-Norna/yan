// 言 · 启动
// 失败时复用等待桥接的整页遮挡；重载整页才重试，避免对半初始化的页面再挂一套事件。
function showBootFailure(error) {
  console.error(error);
  const gate = $("#bridgeGate");
  gate.querySelector("h1").textContent = t("启动失败");
  gate.querySelector("p").textContent = String(error?.message || error).slice(0, 500);
  gate.setAttribute("role", "alert");
  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "text-btn";
  retry.textContent = t("重试");
  retry.onclick = () => location.reload();
  gate.appendChild(retry);
  /** @type {HTMLElement} */ ($(".app")).inert = true;
  document.documentElement.dataset.bridge = "failed";
  retry.focus();
}
async function startPage() {
  // index.html 里写死的字先照译文表换过（中文界面不动），再起页面
  translateStatic();
  // 标签页图标换成衬纸的一笔言（见 03-brush.js 的 BRAND_ICON）
  document.querySelector('link[rel="icon"]')?.setAttribute("href", BRAND_ICON);
  await boot();
}
startPage()
  .catch(showBootFailure)
  .finally(() => delete document.documentElement.dataset.booting);
