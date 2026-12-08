// 言 · 小工具：转义、时间、提示、确认框、按需加载、动效开合
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
/** 仅在渲染串真正变化时才换 innerHTML：保住原节点、滚动、焦点与 SVG 墨迹动效。 @type {WeakMap<Element, string>} */
const renderedHtml = new WeakMap();
/** @param {Element | null | undefined} node @param {string} html */
function setHtmlIfChanged(node, html) {
  if (!node || renderedHtml.get(node) === html) return false;
  node.innerHTML = html;
  renderedHtml.set(node, html);
  return true;
}
// 从一答的长串（思绪可有几百万字）里切出要久留的一段：引擎的切片只是指着原串的一扇窗，留着它就留住整串。
// 长串每追加一回就是一份新的整串，每轮留一片便多钉住一份，长活跑上几百轮页面撑爆。前面接一个字再切掉，逼它另抄一份短的
function ownCopy(text) {
  return (" " + text).slice(1);
}
function safeWebUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return /^https?:$/.test(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}
function safeHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return t("未填写地址");
  }
}
// 格式器只立一回：toLocaleTimeString 每调一次都另起一个，作答中每帧画题头都要调
const TIME_FORMAT = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
function formatTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(date) : TIME_FORMAT.format(date);
}
// 文件名里的本地时刻（2026-11-29T07:30:05）：toISOString 按 UTC 写，东八区凌晨会落成前一天
function localISO(value) {
  const date = value === undefined ? new Date() : new Date(value),
    pad = n => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
// 汉字数字：一、十二、二十三；2 单独出现时用「两」（如「两问」）
const DIGITS = "〇一二三四五六七八九";
function chineseNumber(n, twoAsLiang = false) {
  n = Math.max(0, Math.floor(Number(n) || 0));
  // 英文界面写阿拉伯数字
  if (LANG === "en") return String(n);
  if (n === 2 && twoAsLiang) return "两";
  if (n < 10) return DIGITS[n];
  if (n < 100) {
    const tens = Math.floor(n / 10),
      ones = n % 10;
    return `${tens > 1 ? DIGITS[tens] : ""}十${ones ? DIGITS[ones] : ""}`;
  }
  return String(n);
}
function formatDay(value) {
  const date = new Date(value),
    year = date.getFullYear();
  if (LANG === "en")
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      ...(year !== new Date().getFullYear() ? { year: "numeric" } : {})
    });
  return `${year !== new Date().getFullYear() ? `${[...String(year)].map(d => DIGITS[Number(d)]).join("")}年` : ""}${chineseNumber(date.getMonth() + 1)}月${chineseNumber(date.getDate())}日`;
}
// 一段用时：至多两级——秒、分秒、时分、天时。跑几个钟头的长活写「3 小时 12 分」，不写「192 分」；零头为零就不写
/** @param {number} ms */
function spanText(ms) {
  const s = Math.round((Number(ms) || 0) / 1000),
    pair = (big, unit, small, smallUnit) => `${big} ${unit}${small ? ` ${small} ${smallUnit}` : ""}`;
  return s < 60
    ? t`${s} 秒`
    : s < 3600
      ? pair(Math.floor(s / 60), t("分"), s % 60, t("秒"))
      : s < 86400
        ? pair(Math.floor(s / 3600), t("小时"), Math.floor(s / 60) % 60, t("分"))
        : pair(Math.floor(s / 86400), t("天"), Math.floor(s / 3600) % 24, t("小时"));
}
function dayBucket(value) {
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(value).setHours(0, 0, 0, 0)) / 86400000);
  return days <= 0 ? t("今天") : days < 7 ? t("过去七天") : t("更早");
}
let toastTimer = null;
function toast(message, ms = 2200) {
  const el = $("#toast");
  el.textContent = tr(message);
  showNow(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => hideWithFade(el), ms);
}
// 写进剪贴板；页面没得到剪贴板的准许（VS Code 内置预览、非安全上下文）时借一个文本框走 execCommand。
// 回话说明到底进没进去：两条路都可能落空，此时再报「已复制」，人会照着它把手里那份丢了。提示统一交给 copyAndSay
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    document.body.append(area);
    area.select();
    let copied = false;
    try {
      copied = document.execCommand("copy");
    } catch {
      copied = false;
    }
    area.remove();
    return copied;
  }
}
// 复制，并把结果说出来：成功的那句由调用方给（各处的说法不同），失败只在这一处说。
// quiet 只挡成功那句——代码块要自己改按钮字，不想再来一条 toast；失败照说。需要布尔结果的用法拿返回值
/**
 * @param {string} text
 * @param {{ ok?: string, fail?: string, quiet?: boolean }} [voice]
 */
async function copyAndSay(text, { ok = t("已复制"), fail = t("复制失败，请手动选中后再复制"), quiet = false } = {}) {
  const done = await copyText(text);
  if (!done) toast(fail);
  else if (!quiet) toast(ok);
  return done;
}
function downloadHref(href, name, revoke = false) {
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  link.click();
  if (revoke) setTimeout(() => URL.revokeObjectURL(href), 1000);
}
function downloadText(text, type, name) {
  downloadHref(URL.createObjectURL(new Blob([text], { type })), name, true);
}
// 把正文里的某条消息滚到视口：只滚 #chatScroll 自己，不用 scrollIntoView——它会连带滚动外层容器（页面整体跟着偏一截，尤其在 VS Code 预览与移动端）。
// 要去看别处就不再贴底：生成中落墨的下一帧会把平滑滚动拽回底部，只抖一下
function scrollChatTo(article, block = "start", margin = 12) {
  const host = $("#chatScroll");
  if (!host || !article) return;
  followBottom = false;
  autoScrolling = false;
  // 落在压缩后折起的前文里（display: none，量不出位置）：先展开前文
  revealCompacted(article);
  const offset = article.getBoundingClientRect().top - host.getBoundingClientRect().top,
    target =
      block === "center"
        ? host.scrollTop + offset - Math.max(0, (host.clientHeight - article.offsetHeight) / 2)
        : host.scrollTop + offset - margin;
  host.scrollTo({ top: Math.max(0, target), behavior: reducedMotion.matches ? "instant" : "smooth" });
}
function grow(el) {
  el.style.height = "auto";
  el.style.height = `${Math.min(190, Math.max(44, el.scrollHeight))}px`;
}
// 设置里就地改的文本框（记忆、技能）随字长高：交给 CSS 的 field-sizing: content（见 10-memory.css 的 .memory-text），
// 宽度变了、字体晚到换了字形都由浏览器重排。只在打开那一刻量一回的话，此后多折出的行就被 overflow: hidden 吞掉——
// 下面只是浏览器不认 field-sizing 时的兜底：随输入、随宽度变化重量
/** @param {HTMLTextAreaElement} el */
function fitTextarea(el) {
  if (CSS.supports("field-sizing", "content")) return;
  const fit = () => {
    el.dataset.fitWidth = String(el.clientWidth);
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  fit();
  if (el.dataset.fit) return;
  el.dataset.fit = "1";
  el.addEventListener("input", fit);
  new ResizeObserver(() => el.dataset.fitWidth !== String(el.clientWidth) && fit()).observe(el);
}
// 编辑消息的文本框：随内容长高（浏览器不认 field-sizing 时的兜底），到七成屏高才内滚
function growEditor(el) {
  if (!el) return;
  const fit = () => {
    el.style.height = "auto";
    el.style.height = `${Math.min(innerHeight * 0.7, el.scrollHeight + 2)}px`;
  };
  fit();
  if (!el.dataset.grow) {
    el.dataset.grow = "1";
    el.addEventListener("input", fit);
  }
}
function isMobile() {
  return innerWidth <= 760;
}
// ---------- 浮层：盖在正文上的一层层（查看器、全屏的作品、差遣窗、小菜单、设置、确认框、旁注……） ----------
// Esc 收最上面开着的那一层。各层在自己那一段登记：叫什么、多高（rank，越大越在上）、开着没有、怎么收；Esc 一层也不认得。
// 层次是定好的高低，不是开的先后：图片查看器总盖在卷宗预览上，收小菜单不连带底下的旁注。加一种浮层只需登记一层
/** @typedef {{ name: string, rank: number, open: () => boolean, close: () => void }} Layer */
/** @type {Layer[]} */
const LAYERS = [];
/** @param {Layer} layer */
function defineLayer(layer) {
  LAYERS.push(layer);
  LAYERS.sort((a, b) => b.rank - a.rank);
}
// 收最上面那一层；一层都没开着回 false
function closeTopLayer() {
  const top = LAYERS.find(layer => layer.open());
  top?.close();
  return !!top;
}
// 带 hidden 类开合的那几层：在页上、且没藏着
// 正在退场（leaving）的算已关：关了还在淡出的那一拍里，Esc 该落到下一层
function isShown(selector) {
  const el = $(selector);
  return !!el && !el.classList.contains("hidden") && !el.classList.contains("leaving");
}
// ---------- 浮着的小菜单与弹层：挂在 body 上、按锚点定位，点别处、Esc、锚点所在容器滚动都收 ----------
// 弹层要落定时挂一个 _onClose（目录签即此用）：这里是所有 .chip-pop 唯一的关闭口，回调在移出页面前叫一声，
// 收口的几条路（回车、选好、解开、点别处、Esc、锚点滚动）就都算落定，不必各自补一遍，也不必拿 DOM 观察器等它离开页面。
function closeChipPop() {
  for (const pop of document.querySelectorAll(".chip-pop")) {
    pop.remove();
    /** @type {any} */ (pop)._onClose?.();
  }
  document.querySelectorAll("#workStrips .work-row.ctx-target").forEach(row => row.classList.remove("ctx-target"));
}
function openChipPop(anchor, host, html) {
  closeChipPop();
  const pop = document.createElement("div");
  pop.className = "chip-pop";
  pop.innerHTML = html;
  pop.style.left = `${anchor.offsetLeft}px`;
  host.append(pop);
  return pop;
}
/**
 * 浮着的一块（position: fixed、已在页上）贴着锚点摆：below / above 贴在下边或上边，这边放不下、另一边更宽就翻过去（翻上去的带 drop-up）；
 * beside 贴在右边、上沿对齐，右边放不下翻到左边。末了整块收进界内（默认视口；浮在面板上的可给面板的框），四边留 edge——浮签、菜单、划选的纸签都走这一处
 * @param {HTMLElement} el @param {DOMRect} rect
 * @param {{ side?: "below"|"above"|"beside", align?: "left"|"right"|"center", gap?: number, edge?: number, within?: DOMRect }} [options]
 */
function placeFloating(
  el,
  rect,
  { side = "below", align = "left", gap = 6, edge = 10, within = new DOMRect(0, 0, innerWidth, innerHeight) } = {}
) {
  const width = el.offsetWidth,
    height = el.offsetHeight;
  let left,
    top,
    up = false;
  if (side === "beside") {
    left =
      rect.right + gap + width + edge <= within.right || rect.left - gap - width < within.left + edge
        ? rect.right + gap
        : rect.left - gap - width;
    top = rect.top;
  } else {
    const below = within.bottom - rect.bottom - gap,
      above = rect.top - gap - within.top;
    up = side === "above" ? above >= height + edge || above > below : below < height + edge && above > below;
    top = up ? rect.top - gap - height : rect.bottom + gap;
    left = align === "right" ? rect.right - width : align === "center" ? rect.left + (rect.width - width) / 2 : rect.left;
  }
  el.classList.toggle("drop-up", up);
  el.style.left = `${Math.max(within.left + edge, Math.min(left, within.right - width - edge))}px`;
  el.style.top = `${Math.max(within.top + edge, Math.min(top, within.bottom - height - edge))}px`;
}
// 浮层菜单：挂在 body 上、按锚点定位（fixed），不受侧栏与输入区的滚动、overflow 裁剪；贴近锚点，上下空间不够就翻向另一侧。
// 与目录签的弹层同一套 .chip-pop 外观与关闭逻辑：点别处、Esc、锚点所在容器滚动都收
/** @param {Element} anchor @param {string} html @param {{ align?: "left"|"right", menu?: boolean }} [options] */
function openFloatingPop(anchor, html, { align = "left", menu = true } = {}) {
  closeChipPop();
  const pop = document.createElement("div");
  pop.className = `chip-pop floating${menu ? " chip-menu" : ""}`;
  pop.innerHTML = html;
  pop.addEventListener("click", event => event.stopPropagation());
  pop.dataset.align = align;
  document.body.append(pop);
  placeFloating(pop, anchor.getBoundingClientRect(), { align });
  const scroller = anchor.closest("#history, #chatScroll, .composer-area, #settingsContent");
  scroller?.addEventListener("scroll", closeChipPop, { once: true, passive: true });
  return pop;
}
// 一张菜单：一列项，按钮与点了做什么出自同一份，不必先拼一串按钮、再写一串 if 认是哪个。一项是
//   { id, label, note?, noteClass?, danger?, active?, disabled?, keep?, run(button, pop) }——点了先收菜单再 run（keep 的不收：
//   就地换字的开关、在菜单里接着选的）。字符串原样插进去（分隔线、自带控件的一行，它们的点按由 onClick 接）；假值略去。
// kind 与 key 认「同一处的同一张」：开着时再点一下即收，回 null
/**
 * @typedef {{ id: string, label: string, note?: string, noteClass?: string, danger?: boolean, active?: boolean, disabled?: boolean, keep?: boolean, run: (button: HTMLElement, pop: HTMLElement) => void }} MenuItem
 * @param {Element} anchor
 * @param {(MenuItem|string|false|null|undefined)[]} items
 * @param {{ align?: "left"|"right", kind?: string, key?: string, className?: string, onClick?: (event: MouseEvent) => void }} [options]
 */
function openMenu(anchor, items, { align = "right", kind = "", key = "", className = "", onClick = null } = {}) {
  const same = kind && `.chip-pop[data-kind="${kind}"]${key ? `[data-for="${CSS.escape(key)}"]` : ""}`;
  if (same && document.querySelector(same)) {
    closeChipPop();
    return null;
  }
  const list = /** @type {(MenuItem|string)[]} */ (items.filter(Boolean));
  const html = list
    .map((item, i) => {
      if (typeof item === "string") return item;
      const classes = [item.danger && "danger", item.active && "active"].filter(Boolean).join(" ");
      return `<button type="button" data-menu="${escapeHtml(item.id)}" data-menu-index="${i}"${classes ? ` class="${classes}"` : ""}${item.disabled ? " disabled" : ""}><span>${escapeHtml(item.label)}</span>${item.note ? `<small${item.noteClass ? ` class="${item.noteClass}"` : ""}>${escapeHtml(item.note)}</small>` : ""}</button>`;
    })
    .join("");
  const pop = openFloatingPop(anchor, html, { align });
  if (kind) pop.dataset.kind = kind;
  if (key) pop.dataset.for = key;
  if (className) pop.classList.add(...className.split(/\s+/));
  pop.addEventListener("click", event => {
    const button = /** @type {HTMLElement|null} */ (/** @type {HTMLElement} */ (event.target).closest("[data-menu-index]"));
    if (!button) return onClick?.(event);
    const item = /** @type {MenuItem} */ (list[Number(button.dataset.menuIndex)]);
    if (!item.keep) closeChipPop();
    item.run(button, pop);
  });
  return pop;
}
// 浮着的小菜单（附件签、历史条目的「⋯」、目录签的弹层）：Esc 只收它，别连带把底下的旁注面板也关了
defineLayer({ name: "pop", rank: 90, open: () => !!document.querySelector(".chip-pop"), close: closeChipPop });
// 同风格的确认弹层，替代浏览器自带的 confirm()
let confirmResolve = null;
let confirmReturnFocus = null;
// 左那一枚点下去回什么：寻常是「否」，也有「两边都不是」的场合（未存的稿：存 / 弃 / 点别处＝留下接着改）
let confirmCancelValue = false;
/**
 * @param {{ title: string, body?: string, ok?: string, danger?: boolean, cancel?: string, cancelDanger?: boolean, cancelValue?: any }} options
 *   cancelValue：点左边那一枚时 resolve 的值（默认 false）；点别处与 Esc 一律 resolve false，即什么也不做
 */
function askConfirm({ title, body = "", ok = t("确定"), danger = true, cancel = t("取消"), cancelDanger = false, cancelValue = false }) {
  return new Promise(resolve => {
    settleConfirm(false);
    confirmReturnFocus = document.activeElement;
    confirmResolve = resolve;
    confirmCancelValue = cancelValue;
    $("#confirmTitle").textContent = title;
    $("#confirmBody").textContent = body;
    const button = $("#confirmOk");
    button.textContent = ok;
    button.className = danger ? "danger-btn solid" : "outline-btn";
    const aside = $("#confirmCancel");
    aside.textContent = cancel;
    aside.className = cancelDanger ? "danger-btn" : "outline-btn";
    showNow($("#confirmModal"));
    setTimeout(() => {
      if (confirmResolve === resolve) button.focus();
    }, 0);
  });
}
function settleConfirm(value) {
  if (!confirmResolve) return;
  hideWithFade($("#confirmModal"));
  const resolve = confirmResolve;
  confirmResolve = null;
  resolve(value);
  if (confirmReturnFocus?.isConnected) confirmReturnFocus.focus();
  confirmReturnFocus = null;
}
defineLayer({ name: "confirm", rank: 70, open: () => !!confirmResolve, close: () => settleConfirm(false) });
function trapModalFocus(event, modal) {
  const focusable = [
    ...modal.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ].filter(el => el.getClientRects().length);
  if (!focusable.length) return;
  const first = focusable[0],
    last = focusable.at(-1);
  if (event.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) {
    event.preventDefault();
    first.focus();
  }
}

// ---------- 大体积库按需加载：KaTeX / pdf.js 只在真正用到时才拉，首屏只带 marked + purify + hljs（图表与流程图的库在交互预览里按需载） ----------
const VENDOR = {
  pdf: { src: "./vendor/pdf.min.js", ready: () => window.pdfjsLib },
  katex: { src: "./vendor/katex/katex.min.js", ready: () => window.katex }
};
const vendorLoads = new Map();
function ensureLib(name) {
  const lib = VENDOR[name];
  if (!lib) return Promise.resolve(false);
  if (lib.ready()) return Promise.resolve(true);
  if (!vendorLoads.has(name))
    vendorLoads.set(
      name,
      new Promise(resolve => {
        const script = document.createElement("script");
        script.src = lib.src;
        script.onload = () => resolve(!!lib.ready());
        script.onerror = () => {
          vendorLoads.delete(name);
          script.remove();
          resolve(false);
        };
        document.head.append(script);
      })
    );
  return vendorLoads.get(name);
}
// 弹层与提示的收场：先淡出再 hidden，别硬切
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const inkMotionOff = () => document.documentElement.dataset.inkMotion === "off";
function showNow(el) {
  clearTimeout(el._leaveTimer);
  el.classList.remove("hidden", "leaving");
}
function hideWithFade(el, duration = 170) {
  if (!el || el.classList.contains("hidden")) return;
  clearTimeout(el._leaveTimer);
  if (reducedMotion.matches || inkMotionOff()) {
    el.classList.remove("leaving");
    el.classList.add("hidden");
    return;
  }
  el.classList.add("leaving");
  el._leaveTimer = setTimeout(() => {
    el.classList.remove("leaving");
    el.classList.add("hidden");
  }, duration);
}
// 自动开合的规矩：程序只在两处动手——开始时打开、做完时收起，中间不来回翻。收起前先停一拍，让勾打上、让人看清结果；
// 且只在读者没停在这一块上看时才收：正在往上翻着读的人，内容不能从眼皮底下抽走，留给他自己收。用户亲手开合过的一律不动
const SETTLE_DELAY = 700;
function detailsInView(details) {
  const host = $("#chatScroll") || document.documentElement,
    rect = details.getBoundingClientRect(),
    frame = host.getBoundingClientRect();
  return rect.bottom > frame.top && rect.top < frame.bottom;
}
// 滚轮落在里层自己能滚的框里（思绪、代码、指令输出）且那框还能往上滚：滚的是它，对话没动，不算离开底部。
// 不然边看边往上翻思绪，页面就当读者停下来读了：不再跟着底部，思绪也不收
function wheelScrollsInner(event) {
  for (let el = event.target; el && el !== event.currentTarget; el = el.parentElement)
    if (el.scrollTop > 0 && el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return true;
  return false;
}
// force：做完就收，不看读者是否正停在这块、用户是否亲手开过——运行中摊开、运行完收起，是行迹与帮手时间线的定例。
// 程序要打开的一律走这里、别先看 details.open：收起排着还没到（700 毫秒）、正在收的动画没放完时它都还是 true，
// 照它判断就当已开着、什么也不做，眼看着又收了
function settleDetails(details, open, onClose = null, force = false) {
  if (!details) return;
  if (open) {
    clearTimeout(details._settleTimer);
    details._settleTimer = null;
    return setProcessDetails(details, true);
  }
  if (details._settleTimer || !details.open) return;
  details._settleTimer = setTimeout(() => {
    details._settleTimer = null;
    if (!details.isConnected) return;
    if (!force && (details.dataset.touched || (!followBottom && detailsInView(details)))) return;
    delete details.dataset.touched;
    setProcessDetails(details, false);
    onClose?.();
  }, SETTLE_DELAY);
}
// 这个元素所在的那层滚动容器（正文、差遣面板、工作区、设置页各有一处）。从它往上找第一个能滚的祖先；
// 思绪体、指令输出这种它自己内部的滚动框不算——开合挪的是它们所在的那层。
function foldHostOf(el) {
  let host = el?.parentElement;
  while (host && !/auto|scroll/.test(getComputedStyle(host).overflowY)) host = host.parentElement;
  return host || null;
}
// 手点开合一块内容时，若它整块都在视口顶端之上，收起会让下方内容整体上移一段，看着像自己往上滚了；
// 贴底跟随会再拽一次、越界的位置还会被夹回，两股力叠着更怪（2026-12-01 用户报）。
// 这里把 scrollTop 跟着块的底边挪等量的距离：视口里正看着的内容一动不动。
// 谁都能用：正文、差遣面板、工作区的开合各在自己的滚动容器里，按 el 往上找到它（思绪体等内层滚动不算）。
// 手点开合是阅读动作：顺手停下跟随，要看最新就滚到底或点「回到最新」。
function holdFoldView(el, force = false) {
  if (!el?.isConnected) return null;
  const host = foldHostOf(el);
  if (!host) return null;
  if (!force && el.getBoundingClientRect().bottom > host.getBoundingClientRect().top + 0.5) return null;
  if (host.id === "chatScroll") {
    followBottom = false;
    autoScrolling = false;
  } else if (host.id === "helperScroll") helperFollow = false;
  const hold = { host, el, last: null, raf: 0, until: performance.now() + 900 };
  const tick = () => {
    hold.raf = 0;
    if (!el.isConnected) return;
    const bottom = el.getBoundingClientRect().bottom;
    // 第一帧只记基准：打开时详情体从零长起，这一刻的底边才是视线该跟的起点
    if (hold.last === null) hold.last = bottom;
    else if (Math.abs(bottom - hold.last) > 0.5) {
      host.scrollTop += bottom - hold.last;
      hold.last = el.getBoundingClientRect().bottom;
    }
    if (performance.now() < hold.until) hold.raf = requestAnimationFrame(tick);
  };
  hold.raf = requestAnimationFrame(tick);
  return hold;
}
// 展开折起的前文要托住分隔线：上面那几十条是补画出来的，量完才知道气泡要不要添一枚折角、
// 嵌件长到多高——补画完当下量一次不够，第一批展开时气泡在下一帧才添上折角，线就往下挪了两行。
// 交给 ResizeObserver：布局一落定、画之前就把 scrollTop 补回去，视线不会先跳一下再被拉回。
// 人自己滚了（scrollTop 不是我们写下的那个数）就收手，过了这一段也收手。
/** @param {Element} el @param {number} [ms] */
function holdChatAnchor(el, ms = 1200) {
  const host = $("#chatScroll"),
    messages = $("#messages");
  if (!host || !messages || !el?.isConnected || typeof ResizeObserver !== "function") return null;
  const hold = { host, top: el.getBoundingClientRect().top, applied: host.scrollTop, until: performance.now() + ms, sizes: null, timer: 0 };
  const stop = () => {
    hold.sizes?.disconnect();
    hold.sizes = null;
    clearTimeout(hold.timer);
  };
  const settle = () => {
    if (!hold.sizes || !el.isConnected) return stop();
    if (performance.now() > hold.until || host.scrollTop !== hold.applied) return stop();
    const delta = el.getBoundingClientRect().top - hold.top;
    if (Math.abs(delta) < 0.5) return;
    host.scrollTop = hold.applied + delta;
    hold.top = el.getBoundingClientRect().top;
    // 滚到边界会被夹回：换个基准接着盯，别拿同一个目标反复较劲
    hold.applied = host.scrollTop;
  };
  hold.sizes = new ResizeObserver(settle);
  hold.sizes.observe(messages);
  hold.timer = setTimeout(stop, ms);
  return hold;
}
function releaseFoldView(hold) {
  if (!hold) return;
  if (hold.raf) cancelAnimationFrame(hold.raf);
  hold.raf = 0;
  if (!hold.el.isConnected) return;
  const bottom = hold.el.getBoundingClientRect().bottom;
  if (hold.last === null) return (hold.last = bottom);
  if (Math.abs(bottom - hold.last) > 0.5) hold.host.scrollTop += bottom - hold.last;
  hold.last = bottom;
}
// keepView：手点的开合（行迹、思绪、出处）——托住视线，见 holdFoldView；程序自动开合不托，贴底照旧跟着
function setProcessDetails(details, open, animate = true, keepView = false) {
  if (!details) return;
  if (details._motionAnimation && details._motionTarget === open) return;
  releaseFoldView(details._foldHold);
  details._foldHold = null;
  // 只认自己直接的那层正文：帮手卡片的「帮手 · n 步」里还套着各轮的思绪，不能抓到里头那个去动
  const body = details.querySelector(":scope > .reasoning-body, :scope > .tool-stack-body, :scope > .sub-timeline, :scope > .source-grid");
  const frame = () => {
    const css = getComputedStyle(body);
    return {
      height: `${body.getBoundingClientRect().height}px`,
      marginTop: css.marginTop,
      marginBottom: css.marginBottom,
      paddingTop: css.paddingTop,
      paddingBottom: css.paddingBottom,
      borderTopWidth: css.borderTopWidth,
      borderBottomWidth: css.borderBottomWidth,
      opacity: css.opacity,
      transform: css.transform
    };
  };
  // 半途反向时先记眼前的一帧，撤掉旧动效才量得出完整高度。
  const current = body && details._motionAnimation ? frame() : null;
  details._motionAnimation?.cancel();
  details._motionAnimation = null;
  details._motionTarget = open;
  // 收着时没画身子的行迹（见 paintStack）：开之前先画上，动画才量得出高度
  if (open) details._paintBody?.();
  details.classList.remove("is-closing");
  if (body) {
    body.style.removeProperty("overflow");
    body.style.removeProperty("will-change");
  }
  if (!body || !animate || reducedMotion.matches || inkMotionOff() || typeof body.animate !== "function") {
    const hold = keepView ? holdFoldView(details) : null;
    // 这一下是瞬间换高：基线得在改之前记下，改完才补得回被挪走的距离（无头浏览器默认减少动效，CI 走的正是这条）
    if (hold) hold.last = details.getBoundingClientRect().bottom;
    details.open = open;
    releaseFoldView(hold);
    details._motionTarget = undefined;
    return;
  }
  if (open && details.open && !current) {
    details._motionTarget = undefined;
    return;
  }
  if (!open && !details.open) {
    details._motionTarget = undefined;
    return;
  }
  if (open) details.open = true;
  else details.classList.add("is-closing");
  // height 为零时 padding、border 仍会撑住盒子，margin 也还占着地方；一并收尽才不会在 closed 的那一帧跳一下。
  const full = frame(),
    empty = {
      height: "0px",
      marginTop: "0px",
      marginBottom: "0px",
      paddingTop: "0px",
      paddingBottom: "0px",
      borderTopWidth: "0px",
      borderBottomWidth: "0px",
      opacity: "0",
      transform: "translateY(-5px)"
    };
  body.style.overflow = "hidden";
  body.style.willChange = "height, opacity, transform";
  const frames = [current || (open ? empty : full), open ? full : empty];
  const animation = body.animate(frames, { duration: open ? 420 : 380, easing: "cubic-bezier(.22,.72,.2,1)", fill: "both" });
  details._motionAnimation = animation;
  if (keepView) details._foldHold = holdFoldView(details);
  animation.onfinish = () => {
    if (details._motionAnimation !== animation) return;
    if (!open) details.open = false;
    details.classList.remove("is-closing");
    body.style.removeProperty("overflow");
    body.style.removeProperty("will-change");
    animation.cancel();
    details._motionAnimation = null;
    details._motionTarget = undefined;
    releaseFoldView(details._foldHold);
    details._foldHold = null;
  };
}
// 就地改内容时高度平滑过渡（先量旧高，改完量新高，再从旧高动到新高）：步骤输出的折起摊开、「展开全部」都走这里，
// 别让一块内容凭空出现又凭空消失。动效关掉时直接改。
// 整块重画（innerHTML）的，旧节点改完就不在了：find 取重画后的那一个，从旧高动到它的新高
function morphHeight(el, mutate, duration = 360, find = () => el) {
  if (!el || inkMotionOff() || typeof el.animate !== "function") {
    el?._morph?.cancel();
    return mutate();
  }
  const from = el.getBoundingClientRect().height;
  // 半途反向时先量眼前的高度，再撤旧动效，才能量到真正的新高度。
  el._morph?.cancel();
  // 整块在滚动容器顶端之上的（步骤折起、改动清单展开、工作区的 diff 重画），高度变化同样把视线内容挪走：跟住块底
  const host = foldHostOf(el),
    keep = !!host && el.getBoundingClientRect().bottom <= host.getBoundingClientRect().top + 0.5;
  mutate();
  el = find();
  if (!el) return;
  const to = el.getBoundingClientRect().height;
  if (Math.abs(to - from) < 2) return;
  const animation = el.animate(
    [
      { height: `${from}px`, overflow: "hidden" },
      { height: `${to}px`, overflow: "hidden" }
    ],
    { duration, easing: "cubic-bezier(.22,.72,.2,1)" }
  );
  el._morph = animation;
  const hold = keep ? holdFoldView(el, true) : null;
  animation.onfinish = animation.oncancel = () => {
    if (el._morph !== animation) return;
    el._morph = null;
    releaseFoldView(hold);
  };
}
