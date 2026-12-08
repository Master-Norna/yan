// 言 · Markdown：marked 解析、DOMPurify 净化、代码高亮、公式；正文嵌件的登记表
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
// ---------- 正文嵌件：正文里的一种写法认作一种嵌件，由它自己画、自己起 ----------
// 正文本是 Markdown；要在里头放一块别的东西（交互网页、公式……），不在渲染里逐个加分支，而是登记一种嵌件：
//   fence(language, text)   认围栏代码块：这一块归它就回 true
//   pending(text, language) 流式尾段里这块还没写完时的占位（外框用 .viz-pending，尾段重画时它留在原处不闪，见 paintTail）；不给就照常显示代码
//   html(text, language)    写完了的样子
//   mount(root)             画进页面之后再起来的一步（沙箱载入、库到了补画……）；正文、旁注、预览每回画完都走一遍
//   bind()                  开页时接一次的事件（工具条的点按、沙箱报来的消息……）
// 只给 mount 的是借别的写法落进正文的（公式由 marked 的扩展画占位、引用的画面是带 data-file 的链接），画完了在这里补。
// 加一种嵌件只需一份登记；交互网页见 10-html-app.js。链接也可照此认作入口（在 marked 的 link 上查一遍登记），眼下没有要的，便没接
/** @typedef {{ name: string, fence?: (language: string, text: string) => boolean, pending?: (text: string, language: string) => string, html?: (text: string, language: string) => string, mount?: (root: Element) => void, bind?: () => void }} Embed */
/** @type {Embed[]} */
const EMBEDS = [];
/** @param {Embed} embed */
function defineEmbed(embed) {
  EMBEDS.push(embed);
}
// ---------- Markdown：marked 解析、DOMPurify 净化、highlight.js 代码高亮、KaTeX 公式 ----------
const PURIFY_OPTIONS = { ADD_ATTR: ["target"], FORBID_TAGS: ["style", "form", "iframe", "object", "embed"] };
function setupMarkdown() {
  if (!window.marked) return;
  const inlineMath = {
    name: "mathInline",
    level: "inline",
    start(src) {
      const m = src.match(/\$(?!\s)|\\\(/);
      return m ? m.index : -1;
    },
    tokenizer(src) {
      const m = src.match(/^\$(?!\s)((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d)/) || src.match(/^\\\(([\s\S]+?)\\\)/);
      return m ? { type: "mathInline", raw: m[0], text: m[1] } : undefined;
    },
    renderer(token) {
      return renderMath(token.text, false);
    }
  };
  const blockMath = {
    name: "mathBlock",
    level: "block",
    start(src) {
      const m = src.match(/\$\$|\\\[/);
      return m ? m.index : -1;
    },
    tokenizer(src) {
      const m = src.match(/^\$\$([\s\S]+?)\$\$(?:\n+|$)/) || src.match(/^\\\[([\s\S]+?)\\\](?:\n+|$)/);
      return m ? { type: "mathBlock", raw: m[0], text: m[1].trim() } : undefined;
    },
    renderer(token) {
      return `<div class="math-block">${renderMath(token.text, true)}</div>\n`;
    }
  };
  // Windows 绝对路径里的反斜杠是分隔符，不是 Markdown 的转义：\. \_ \- 被吃掉，E:\聊天记录\.yan 就成了 E:\聊天记录.yan，链接打不开、复制下来也是错的。
  // 正文里的整段路径认作一件，原样显示（路径里的 _ 也不当强调）；相对路径、网址里的反斜杠仍按转义算（模型常写 a\_b.md）
  const windowsPath = {
    name: "windowsPath",
    level: "inline",
    start(src) {
      const m = src.match(/(?<![A-Za-z0-9_])[a-z]:\\|\\\\[\w.-]+\\/i);
      return m ? m.index : -1;
    },
    tokenizer(src) {
      const m = src.match(/^(?:[a-z]:\\|\\\\[\w.-]+\\)[^\s"'`<>|*?()[\]（）「」《》，。；：！？、]*/i);
      return m ? { type: "windowsPath", raw: m[0] } : undefined;
    },
    renderer(token) {
      return escapeHtml(token.raw);
    }
  };
  marked.use({
    gfm: true,
    breaks: true,
    tokenizer: {
      // 删除线只认 ~~两道~~：marked 的 GFM 连单个 ~ 也认，中文正文常拿 ~ 写区间（0.13~0.24x、0.1~2 秒），一行有两处便被划掉。
      // 交回 false 由 marked 原样处理双道的；单道的交回空，不算删除线，落回正文
      del(src) {
        return src.startsWith("~~") ? false : undefined;
      },
      // 链接与图片的目标从原文取回：放在分词这一层，渲染和记成品（只分词，见 22-changes.js）拿到的是同一条路。\( \) 仍算转义，那是配平括号的写法
      link(src) {
        const token = marked.Tokenizer.prototype.link.call(this, src),
          target = token && /^[\s\S]*\]\(\s*(?:<([^>\n]+)>|(\S+?))(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)$/.exec(token.raw);
        const path = target && (target[1] || target[2]);
        if (path && /^(?:[a-z]:\\|\\\\[\w.-]+\\)/i.test(path)) token.href = path.replace(/\\([()])/g, "$1");
        return token;
      }
    },
    renderer: {
      code({ text, lang }) {
        return codeBlockHtml(text, lang);
      }
    },
    extensions: [blockMath, inlineMath, windowsPath]
  });
  if (window.DOMPurify) {
    // 模型写「下载《x.docx》」时常把链接指向 sandbox:/、file:/// 或一个裸文件名——页面上没有这样的路。
    // 把文件名记在 data-file、原路记在 data-path 上，去掉 href；点击时先按原路取件，取不到再按这段对话的落脚处找同名件；找到即打开预览（见 13-files/15-refs.js）。
    DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
      if (!(node.tagName === "A" && data.attrName === "href")) return;
      // 链接不要求扩展名也说不出个所以然的留着原样（页内锚点、邮件、网址）
      const name = localFileName(data.attrValue);
      if (!name) return;
      node.setAttribute("data-file", name);
      node.setAttribute("data-path", data.attrValue);
      data.keepAttr = false;
    });
    // 正文里的一幅图，从不交给浏览器自己去取：模型写的路（相对、Windows 绝对、sandbox:/、认不出名字的）都记下来，由页面按这段对话的落脚处认，
    // 取不到就留说明文字（见 drawRefImage）。两类另处置：data: 本身就是数据；http(s) 外链另记 data-remote，人点了才经桥接取（见 renderRemoteShots）。
    // 这一步落在 beforeSanitizeAttributes，比逐属性那道钩子早：marked 会把带反斜杠的路编成 C:%5C…，DOMPurify 见协议不合法就把 src 整个丢掉，
    // 逐属性那道钩子根本收不到，Windows 绝对路径的图便只剩一个没有 src 的 img。srcset 也一样——浏览器会从它去取，一并收下
    DOMPurify.addHook("beforeSanitizeAttributes", node => {
      if (node.tagName === "SOURCE") {
        node.removeAttribute("srcset");
        return;
      }
      // 会画出破图的还有 input[type=image]：同样不交给浏览器去取（正文里极少见，但一处守住）。
      // 属性值大小写照原样读回来，TYPE=IMAGE 也认（HTML 里它不分大小写）
      if (node.tagName === "INPUT" && /^image$/i.test(node.getAttribute("type") || "")) {
        node.removeAttribute("src");
        return;
      }
      if (node.tagName !== "IMG") return;
      const set = firstSrcsetCandidate(node.getAttribute("srcset")),
        src = node.getAttribute("src"),
        // src 空着（src=""）而给了 srcset 的，srcset 说了算：?? 只在 src 完全缺失时才看它，空串会被当成图源，
        // 被 srcset 指着的那幅图就根本没被认过；两样都没有才是 null
        raw = src && src.trim() ? src : set || src;
      node.removeAttribute("src");
      node.removeAttribute("srcset");
      if (raw === null) return;
      const value = String(raw).trim();
      if (/^data:/i.test(value)) {
        node.setAttribute("src", value);
        return;
      }
      if (/^https?:\/\//i.test(value)) {
        node.setAttribute("data-remote", value);
        return;
      }
      // 图不要求扩展名：模型把要画的图写成「![图](chart)」时，照原样留着页面就去取本页的 /chart，落成破图。
      // 名字认不出的（空、./、#、以 / 收尾）也记下原路，走同一套兜底，不留 src。
      // 名字从原值取（localFileName 自己会解转义）：先解一遍再给它，plot%231.png 会被当成带片段的 plot
      const name = localFileName(value, true);
      if (name) node.setAttribute("data-file", name);
      node.setAttribute("data-path", value);
    });
    DOMPurify.addHook("afterSanitizeAttributes", node => {
      if (node.tagName === "A" && node.hasAttribute("href")) {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
      if (node.tagName === "INPUT") node.setAttribute("disabled", "");
    });
  }
}
// srcset 里第一个候选：data: 本体带逗号（data:image/png;base64,AAAA），不能按逗号切；
// 它的地址里没有空白，取到第一段空白为止即可
/** @param {string|null} set */
function firstSrcsetCandidate(set) {
  const text = String(set || "").trim();
  if (!text) return "";
  return (/^data:/i.test(text) ? text.split(/\s+/)[0] : text.split(",")[0].trim().split(/\s+/)[0]) || "";
}
// 不是网址、末段像个文件名的链接：取出文件名。网址、邮件、页内锚点都不算；bare 时末段不必带扩展名
// 先去掉 ?# 再解转义、最后切段：反过来（先解再切）会把 plot%231.png 当成带片段的 plot 截掉；
// 而解转义后那段 Windows 的路（marked 写成 %5C…）才是带斜杠的整条路，先切则取不出末段、名成了空
/** @param {string} href @param {boolean} [bare] */
function localFileName(href, bare = false) {
  const raw = String(href || "").trim();
  if (!raw || /^(?:https?|mailto|tel|data|blob):/i.test(raw) || raw.startsWith("#")) return "";
  let path = raw.replace(/[?#].*$/, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    // 整条解不开（如目录名里带一个裸 %）：只解末段，别让前面那个 % 把文件名的 %20 也留住——
    // 留住就成了盘上不存在的名字，按同名找回也找不着
    const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")),
      name = path.slice(at + 1);
    try {
      path = path.slice(0, at + 1) + decodeURIComponent(name);
    } catch {}
  }
  const name = path.split(/[\\/]/).pop();
  return (bare ? /^[^<>:"|?*\u0000-\u001f]+$/ : /^[^<>:"|?*\u0000-\u001f]+\.[a-z0-9]{1,8}$/i).test(name) ? name : "";
}
function renderMath(tex, display) {
  // KaTeX 未加载时先放一个占位，库到位后由 renderPendingMath 就地替换；流式尾段每帧重绘，加载完成后自然变成正式渲染
  if (!window.katex) {
    void ensureLib("katex");
    return `<span class="math-pending" data-tex="${escapeHtml(tex)}" data-display="${display ? "1" : "0"}"><code>${escapeHtml(tex)}</code></span>`;
  }
  try {
    return window.katex
      ? katex.renderToString(tex, { displayMode: display, throwOnError: false, output: "html", strict: "ignore" })
      : `<code>${escapeHtml(tex)}</code>`;
  } catch {
    return `<code>${escapeHtml(tex)}</code>`;
  }
}
// 尾段每帧整段重画，占位框若跟着重建，虚痕的呼吸每帧都从头来一遍：这里把已在页上的那个占位框留在原处不动，
// 只换它周围的内容；行数变了就让虚痕吸一口墨
function paintTail(tail, html) {
  const live = [...tail.querySelectorAll(".viz-pending")].at(-1);
  if (!live || live.parentNode !== tail) {
    tail.innerHTML = html;
    return;
  }
  const fresh = document.createElement("div");
  fresh.innerHTML = html;
  const next = [...fresh.querySelectorAll(".viz-pending")].at(-1);
  if (!next || next.parentNode !== fresh || next.dataset.vizPending !== live.dataset.vizPending) {
    tail.innerHTML = html;
    return;
  }
  const grew = live.dataset.lines !== next.dataset.lines;
  live.dataset.lines = next.dataset.lines;
  if (grew) pulseInkStroke(live);
  live.setAttribute("aria-label", next.getAttribute("aria-label"));
  for (const node of [...tail.childNodes]) if (node !== live) node.remove();
  const before = [],
    after = [];
  let seen = false;
  for (const node of [...fresh.childNodes]) {
    if (node === next) seen = true;
    else (seen ? after : before).push(node);
  }
  live.before(...before);
  live.after(...after);
}
function codeBlockHtml(text, lang) {
  const language = String(lang || "")
      .trim()
      .split(/\s+/)[0]
      .toLowerCase(),
    known = !!(window.hljs && language && hljs.getLanguage(language));
  // 归哪种嵌件就由它画：流式尾段还没写完时画占位（不给占位的照常显示代码）
  const embed = EMBEDS.find(item => item.fence?.(language, text));
  if (embed && !suppressViz) return embed.html(text, language);
  if (embed?.pending) return embed.pending(text, language);
  let html;
  try {
    html = known ? hljs.highlight(text, { language, ignoreIllegals: true }).value : escapeHtml(text);
  } catch {
    html = escapeHtml(text);
  }
  return `<div class="code-block"><div class="code-head"><span class="code-lang">${escapeHtml(language || "text")}</span>${vizTool("data-copy-code", t("复制"), "copy")}</div><pre><code class="hljs${known ? ` language-${escapeHtml(language)}` : ""}">${html}</code></pre></div>\n`;
}
function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
async function renderPendingMath(root) {
  if (!root.querySelector(".math-pending") || !(await ensureLib("katex"))) return;
  for (const el of root.querySelectorAll(".math-pending")) {
    el.insertAdjacentHTML(
      "afterend",
      window.DOMPurify ? DOMPurify.sanitize(renderMath(el.dataset.tex || "", el.dataset.display === "1"), PURIFY_OPTIONS) : ""
    );
    el.remove();
  }
}
// 画进页面之后：各种嵌件起来（见上 EMBEDS 的 mount）
function renderEnhancements(root) {
  for (const embed of EMBEDS) embed.mount?.(root);
  mendImages(root);
}
// 一幅图取不到，哪儿也不留破图：正文里留下它想说的那句话（alt），带框的小样干脆收掉。
// 这一道兜的是所有画图的路（缩略图、外链图、坏掉的数据图、往后新加的），而各条路自己的兜底仍先跑——
// 由 drawRefImage 接手的图打了 data-refImage，不去抢它「按同名找回」的那一步
/** @param {Element} root */
function mendImages(root) {
  for (const node of root.querySelectorAll?.("img:not([data-mended])") || []) {
    const img = /** @type {HTMLImageElement} */ (node);
    if (img.dataset.refImage) continue;
    img.dataset.mended = "1";
    const mended = () => {
      if (!img.isConnected || !img.getAttribute("src")) return;
      const words = img.getAttribute("alt") || "",
        shot = img.closest(".reply-shot, .fi-thumb, .quote-shot");
      if (shot && !words) shot.remove();
      else if (shot) shot.replaceWith(words);
      else img.replaceWith(words);
    };
    img.addEventListener("error", mended, { once: true });
    // 监听挂上之前就失败了的（页面里早有一阵、src 早取过；正在取的 complete 是 false，不碰）
    if (img.complete && img.naturalWidth === 0) mended();
  }
}
defineEmbed({ name: "math", mount: root => void renderPendingMath(root) });
// 正文里引了工具交回的画面（模型写「![截图](page-1.png)」或「[查看截图](page-1.png)」）：就地画出那幅，点开进图片查看器。
// 原件本就作附件挂在那一步上（见 mcpResultImages、generate_image），不另存；先认这一答的，再认前几答的（「把刚才那幅再放出来」）。
// 都不是的：图与链接都是目录里的一件（模型自己存的图表、前几回收进卷宗的图），算路与认件见 15-refs.js
/** @param {Element} root */
function renderReplyShots(root) {
  // 模型自己写的 data: 图，坏了（编的、截断的）留下说明文字，与认不出的本机图一样不画破图
  // （decode 在画好之前、之后问都答得上；不看 naturalWidth：不带尺寸的 SVG 也是 0）
  /** @type {NodeListOf<HTMLImageElement> | []} */
  const inline = root.querySelectorAll?.(":is(.markdown, .trail-note, .sub-report) img[src^='data:']") || [];
  for (const img of inline) img.decode().catch(() => img.isConnected && img.replaceWith(img.getAttribute("alt") || ""));
  const remote = renderRemoteShots(root),
    refs = root.querySelectorAll?.(":is(.markdown, .trail-note, .sub-report) :is([data-file], [data-path])") || [];
  if (!refs.length && !remote) return;
  const c = currentConversation(),
    messages = c ? everyMessage(c) : [];
  for (const ref of refs) {
    const id = ref.closest("[data-message]")?.getAttribute("data-message"),
      name = ref.getAttribute("data-file"),
      upTo = messages.findIndex(item => item.id === id),
      file = (upTo < 0 ? [] : [messages[upTo], ...messages.slice(0, upTo).reverse()])
        .map(message =>
          allSteps(message)
            .flatMap(step => step.attachments || [])
            .findLast(item => item.kind === "image" && item.name === name)
        )
        .find(Boolean),
      words = ref.getAttribute("alt") || name || "";
    if (!file) {
      if (ref.tagName === "IMG") drawRefImage(ref, refAnchor(ref), words);
      continue;
    }
    const shot = replyShotNode(file.name);
    shot.dataset.openImage = file.id;
    shot.innerHTML = `<img data-thumb="${escapeHtml(file.id)}" alt="${escapeHtml(words)}">`;
    shotShape(shot);
    // 图换成那幅；链接留着字（点了也是看图），画面接在后面
    if (ref.tagName === "IMG") ref.replaceWith(shot);
    else {
      ref.removeAttribute("data-file");
      ref.setAttribute("data-open-image", file.id);
      ref.after(shot);
    }
  }
  groupReplyShots(root);
  void loadThumbnails(root);
}
// 一幅小样的外框：点开看那一幅
/** @param {string} name */
function replyShotNode(name) {
  const shot = document.createElement("span");
  shot.className = "fi fi-thumb reply-shot";
  shot.setAttribute("role", "button");
  shot.tabIndex = 0;
  shot.title = t`查看 ${name}`;
  return shot;
}
// 整页长截图（高过宽的两倍）从顶上取景，点开看全幅；别的整幅见。横幅在一叠里斜开得少（见 40-markdown.css）
/** @param {HTMLElement} shot */
function shotShape(shot) {
  shot.querySelector("img")?.addEventListener("load", e => {
    const img = /** @type {HTMLImageElement} */ (e.target);
    shot.classList.toggle("long", img.naturalHeight > img.naturalWidth * 2);
    shot.classList.toggle("wide", img.naturalWidth > img.naturalHeight * 1.2);
  });
}
// 正文里的外链图（![图](https://…)）：页面不直连外站（CSP 的 img-src 只许本机）——不然一张图就能把对话里的字带出去
// （网页里的话诱着模型写出带参数的图址，页面一画就发了）。所以先画一张素纸，写图名与来处，人点了才经桥接取来
// （POST /api/remote-image：地址门禁同翻网页、只收图），就地画成与别的图一样的一幅；这一回开着页取过的都记着，重画不再问。
// 取不到的写明缘由，再点交系统浏览器去开
/** @type {Map<string, { data: string, size: number }>} */
const remoteShots = new Map();
/** @type {Map<string, string>} 正取着的（空串）与没取到的缘由 */
const remoteShotTrouble = new Map();
/** @param {Element} root @returns {number} 换了几处 */
function renderRemoteShots(root) {
  const imgs = root.querySelectorAll?.(":is(.markdown, .trail-note, .sub-report) img[data-remote]") || [];
  for (const img of imgs) img.replaceWith(remoteShotNode(img.getAttribute("data-remote") || "", img.getAttribute("alt") || ""));
  return imgs.length;
}
/** @param {string} url @param {string} words 图名（alt） */
function remoteShotNode(url, words) {
  const got = remoteShots.get(url),
    shot = document.createElement("span");
  shot.className = "fi fi-thumb";
  shot.setAttribute("role", "button");
  shot.tabIndex = 0;
  if (got) {
    shot.classList.add("reply-shot");
    shot.dataset.openRemote = url;
    shot.dataset.name = words;
    shot.title = t`查看 ${words || stageHost(url)}`;
    shot.innerHTML = `<img src="${escapeHtml(got.data)}" alt="${escapeHtml(words)}">`;
    shotShape(shot);
    return shot;
  }
  // 与取来后那幅同一张折角纸（设计稿/129 丁）：当中一枚淡远山，下方图名与来处作落款；
  // 要做的事（取来、改在浏览器里开）只在指着时换上来，平时不写一句说明
  const trouble = remoteShotTrouble.get(url),
    host = stageHost(url),
    [rest, act] =
      trouble === undefined ? [host, t("取来一看")] : trouble ? [t`未能取来：${trouble}`, t("改在浏览器里打开")] : [t("正在取来…"), ""];
  shot.classList.add("remote-shot");
  shot.classList.toggle("failed", !!trouble);
  shot.classList.toggle("loading", trouble === "");
  shot.dataset.remoteImage = url;
  shot.dataset.alt = words;
  shot.title = url;
  shot.setAttribute("aria-label", `${words || t("外链图")} · ${host} · ${act || rest}`);
  shot.innerHTML = `${brushIcon("stage", "remote-shot-hills")}<span class="remote-shot-foot"><b>${escapeHtml(words || t("外链图"))}</b><small class="rest">${escapeHtml(rest)}</small>${act ? `<small class="act">${escapeHtml(act)}</small>` : ""}</span>`;
  shot.addEventListener("click", () => void fetchRemoteShot(url));
  shot.addEventListener("keydown", e => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    void fetchRemoteShot(url);
  });
  return shot;
}
/** @param {string} url */
async function fetchRemoteShot(url) {
  const trouble = remoteShotTrouble.get(url);
  if (trouble === "") return;
  if (trouble)
    return void bridge("/api/stage/open", { url }).then(
      () => toast(t("已交给系统浏览器")),
      error => toast(t`打开失败：${String(error.message || error).slice(0, 80)}`)
    );
  remoteShotTrouble.set(url, "");
  refreshRemoteShots(url);
  try {
    remoteShots.set(url, await bridge("/api/remote-image", { url }));
    remoteShotTrouble.delete(url);
  } catch (error) {
    remoteShotTrouble.set(url, tr(String(/** @type {any} */ (error).message || error).slice(0, 28)) || t("未知缘由"));
  }
  refreshRemoteShots(url);
}
// 同一图址在页上的各处一并换（流式重画过的、别的答里引了同一幅的）；取到的接进前后的一叠
/** @param {string} url */
function refreshRemoteShots(url) {
  const roots = new Set();
  for (const chip of document.querySelectorAll(`[data-remote-image="${CSS.escape(url)}"]`)) {
    const next = remoteShotNode(url, /** @type {HTMLElement} */ (chip).dataset.alt || "");
    chip.replaceWith(next);
    const root = next.closest(".markdown, .trail-note, .sub-report");
    if (root) roots.add(root);
  }
  if (remoteShots.has(url)) for (const root of roots) groupReplyShots(root);
  // 取回来的那幅若也打不开，同样不留破图
  for (const root of roots) mendImages(root);
}
// 接连几幅（一轮画的几稿）收成一叠，不一路往下堆：同段里只隔着换行的，或这段以图收尾、下一段只有图的。
// 流式时已收尾的段落一段段补进来，这里每回把新到的接进前面那一叠；只在同一个容器里挪，尾段重画时不会多出一份
/** @param {Element} root */
function groupReplyShots(root) {
  const isGap = node => (node.nodeType === Node.TEXT_NODE ? !node.textContent.trim() : node.nodeName === "BR"),
    isShot = node => node?.nodeType === Node.ELEMENT_NODE && node.matches(".reply-shot, .reply-shots"),
    onlyShots = node => node?.nodeName === "P" && [...node.childNodes].every(child => isGap(child) || isShot(child)),
    after = node => {
      for (let next = node.nextSibling; next; next = next.nextSibling) if (!isGap(next)) return isShot(next) ? next : null;
      const following = node.parentElement?.nodeName === "P" ? node.parentElement.nextElementSibling : null;
      return onlyShots(following) ? [...following.childNodes].find(isShot) : null;
    },
    trimAround = node => {
      while (node.previousSibling && isGap(node.previousSibling) && node.previousSibling.nodeName === "BR") node.previousSibling.remove();
      while (node.nextSibling && isGap(node.nextSibling)) node.nextSibling.remove();
    };
  for (const first of root.querySelectorAll(".reply-shots, .reply-shot")) {
    if (!first.isConnected || first.parentElement.classList.contains("reply-shots") || !after(first)) continue;
    let row = first;
    if (!first.classList.contains("reply-shots")) {
      row = document.createElement("span");
      row.className = "reply-shots";
      first.before(row);
      row.append(first);
    }
    for (let next = after(row); next; next = after(row)) {
      const from = next.parentElement;
      row.append(...(next.classList.contains("reply-shots") ? next.children : [next]));
      if (next.classList.contains("reply-shots")) next.remove();
      if (from !== row.parentElement && [...from.childNodes].every(isGap)) from.remove();
      trimAround(row);
    }
  }
  // 叠上只露最上一幅，叠下写共几幅（见 40-markdown.css）；各幅都在答末成品条与卷宗里
  for (const row of root.querySelectorAll(".reply-shots")) row.dataset.count = t`共 ${row.children.length} 幅`;
}
defineEmbed({ name: "shot", mount: renderReplyShots });
function renderMarkdown(source = "") {
  const text = String(source).replace(/^\n+|\n+$/g, "");
  if (!text) return "";
  const plain = () => `<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p>`;
  if (!window.marked || !window.DOMPurify) return plain();
  try {
    return DOMPurify.sanitize(marked.parse(liftBareHtml(text), { async: false }), PURIFY_OPTIONS);
  } catch {
    return plain();
  }
}
// 这段文字末尾是否还在代码围栏里：按 CommonMark 记开围栏的字符与长度，同字符、不短于它、后面没别的字的一行才算合上。
// 只数围栏行的奇偶不行：````markdown 里嵌着 ```bash 时，内层那两行会把里外颠倒
function inOpenFence(text) {
  let open = null;
  for (const line of text.split("\n")) open = fenceAfter(open, line);
  return !!open;
}
/** 过了这一行，围栏开着的是哪一道（null 即不在围栏里） @param {{ mark: string, length: number }|null} open @param {string} line */
function fenceAfter(open, line) {
  const fence = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
  if (!fence) return open;
  if (!open) return { mark: fence[1][0], length: fence[1].length };
  return fence[1][0] === open.mark && fence[1].length >= open.length && !fence[2].trim() ? null : open;
}
// 流式渲染的分段点：最后一个空行，且它前面没有未闭合的代码围栏（裸写的交互内容提进围栏后算，见 liftBareHtml）、后面不是列表 / 缩进 / 表格的延续；
// 以标签收尾的一段要等下一段起头不是标签才分（一段裸 HTML 被分开，提进围栏的就只剩半截）
function stableCut(content) {
  const listy = line => /^\s*(?:[-*+]|\d+[.)])\s/.test(line) || /^\s+\S/.test(line);
  let cut = content.lastIndexOf("\n\n");
  /** @type {Set<number>|undefined} */
  let openCuts;
  while (cut > 0) {
    const prevLine = content.slice(content.lastIndexOf("\n", cut - 1) + 1, cut),
      nextEnd = content.indexOf("\n", cut + 2),
      nextLine = content.slice(cut + 2, nextEnd < 0 ? content.length : nextEnd);
    let inFence,
      unlifted = false;
    if (openCuts) inFence = openCuts.has(cut);
    else {
      const before = content.slice(0, cut),
        lifted = liftBareHtml(before);
      inFence = inOpenFence(lifted);
      unlifted = lifted.length === cut;
    }
    const continues =
      /^\s+\S/.test(nextLine) ||
      (listy(nextLine) && listy(prevLine)) ||
      (/^\s*\|/.test(nextLine) && prevLine.includes("|")) ||
      (/>\s*$/.test(prevLine) && (!nextLine || HTML_LINE.test(nextLine)));
    if (!inFence && !continues) break;
    cut = content.lastIndexOf("\n\n", cut - 1);
    // 候选都在换行前。HTML 提升的空行向后看，只在短前缀已经无行可看时才会受新增行影响，只可能续长末段。
    // 提升只插入围栏；长前缀没提升，则更短的也没有。否则照旧按各自的前缀算，不拿整段或尾段的状态代替。
    if (unlifted && cut > 0) openCuts = openFenceCuts(content, cut);
  }
  return Math.max(0, cut);
}

/** 一次记下指定断点及之前的空行中，哪些在未闭合的围栏里。@param {string} content @param {number} lastCut */
function openFenceCuts(content, lastCut) {
  const cuts = new Set();
  let open = null;
  for (let start = 0; start <= lastCut; ) {
    const end = content.indexOf("\n", start);
    open = fenceAfter(open, content.slice(start, end));
    if (open && content[end + 1] === "\n") cuts.add(end);
    start = end + 1;
  }
  return cuts;
}

// 正文里的代码块：复制；各种嵌件自己的事件由它们各自接上（见 EMBEDS 的 bind）
function bindContentEvents() {
  document.addEventListener("click", async e => {
    const copy = e.target.closest("[data-copy-code]");
    if (copy) {
      // 小画钮不换字（换了画就没了），由 copyAndSay 说一声；别处的字钮自己换成「已复制」，失败就不动它
      const done = await copyAndSay(copy.closest(".code-block")?.querySelector("code")?.textContent || "", {
        quiet: !copy.classList.contains("code-icon")
      });
      if (!done || copy.classList.contains("code-icon")) return;
      copy.textContent = t("已复制");
      setTimeout(() => (copy.textContent = t("复制")), 1200);
    }
  });
  for (const embed of EMBEDS) embed.bind?.();
}
