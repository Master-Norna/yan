// 言 · 渲染 · 对话：一段对话与其中各条消息的画法、就地同步与收尾
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
let lastRenderedConvId = null,
  convergeTimer = null;
const nodeSig = new WeakMap();
let lastVizThemeKey = "";
// 跟随时只记「贴底」，不为恢复时用不到的锚点量一遍旧消息。
/** @typedef {{ follow: true } | { follow: false, top: number, anchorId: string, anchorOffset: number }} ScrollSnapshot */
/** @returns {ScrollSnapshot | null} */
function scrollSnapshot() {
  const host = $("#chatScroll");
  if (!host || !currentId || view !== "chat") return null;
  if (followBottom) return { follow: true };
  const top = host.scrollTop,
    hostTop = host.getBoundingClientRect().top;
  for (const node of host.querySelectorAll("#messages [data-message]")) {
    const rect = node.getBoundingClientRect();
    if (rect.bottom > hostTop + 1) return { follow: false, top, anchorId: node.dataset.message || "", anchorOffset: rect.top - hostTop };
  }
  return { follow: false, top, anchorId: "", anchorOffset: 0 };
}
function rememberScrollPosition() {
  const snapshot = scrollSnapshot();
  if (snapshot && currentId) scrollPositions.set(currentId, snapshot);
}
// 下一帧补校时，若别处已改了跟随（翻版本、点出处），不再套用旧快照。
// 跟随恢复到最新，不回到离开时的坐标：这段在别处可能又长了一截。
/** @param {ScrollSnapshot} snapshot */
function restoreScrollPosition(snapshot, { follow = true } = {}) {
  const host = $("#chatScroll");
  if (!host) return;
  if (follow) followBottom = snapshot.follow;
  else if (snapshot.follow !== followBottom) return;
  if (snapshot.follow === true) {
    host.scrollTop = Math.max(0, host.scrollHeight - host.clientHeight);
    return;
  }
  const anchor = snapshot.anchorId ? host.querySelector(`[data-message="${CSS.escape(snapshot.anchorId)}"]`) : null;
  if (anchor && !anchor.classList?.contains("compacted"))
    host.scrollTop += anchor.getBoundingClientRect().top - host.getBoundingClientRect().top - snapshot.anchorOffset;
  else host.scrollTop = Math.min(snapshot.top, Math.max(0, host.scrollHeight - host.clientHeight));
}
// 标题下的元信息行：日期、几问、旁注、图；一答收尾后也刷一次。绑定（更换）目录、存入卷宗都在侧栏对话的「⋯」里，这里不重复
/** @param {Conversation} c */
function renderChatMeta(c) {
  $("#chatMeta").innerHTML =
    t`${escapeHtml(formatDay(c.createdAt))} · ${escapeHtml(chineseNumber(c.messages.filter(m => m.role === "user" && !m.relay).length, true))}问${visibleThreads(c).length ? ` · <button class="chat-meta-notes" type="button" data-open-notes title="${t(`打开旁注`)}">${t`旁注 ${visibleThreads(c).length}`}</button>` : ""}${isWork(c) ? intentGlance(c) : ""}`;
  renderRunningHead();
  requestAnimationFrame(syncRunningHead);
}
// 图属于目录（见 19-intent/50-glance.js）
function intentGlance(c) {
  const html = intentGlanceHtml(c);
  return html ? ` · ${html}` : "";
}
// 书眉：标题滚出视口后才显出题名与问数（工作目录立了图的，再带一枚图）。字随 renderChatMeta 与改标题刷新（renderRunningHead），滚动时只切显隐（syncRunningHead）
function renderRunningHead() {
  const c = currentConversation(),
    head = $("#runningHead");
  if (c) {
    const notes = visibleThreads(c).length;
    head.querySelector(".running-head-title").textContent = c.title;
    head.querySelector(".running-head-meta").textContent =
      t`${chineseNumber(c.messages.filter(m => m.role === "user" && !m.relay).length, true)}问${notes ? t` · 旁注 ${notes}` : ""}`;
    head.querySelector(".running-head-intent").innerHTML = intentGlanceHtml(c, true);
  }
  syncRunningHead();
}
// 翻到一段摊开的行迹中间——它的题头已滚上去、身子还占着眼前——顶栏右侧、对话那一列的右缘处浮出一枚「收起行迹」：一点即收，停回题头处。
// 行迹一长，最上面那行题头就滚出屏外，要收得先翻回去找。左边的书眉照旧是题名，不跟着换（见 设计稿/12-改动条与行迹 三·甲）
function trailUnderHead() {
  const top = $("#chatScroll").getBoundingClientRect().top;
  for (const stack of document.querySelectorAll("#messages .assistant-block > details.tool-stack[open]")) {
    const summary = stack.querySelector(":scope > summary");
    if (summary && summary.getBoundingClientRect().bottom < top + 4 && stack.getBoundingClientRect().bottom > top + 90) return stack;
  }
  return null;
}
function syncRunningHead() {
  $("#runningHead").classList.toggle(
    "shown",
    !!currentConversation() && $("#chatTitle").getBoundingClientRect().bottom < $("#chatScroll").getBoundingClientRect().top + 4
  );
  const fold = $("#trailFold"),
    trail = currentConversation() ? trailUnderHead() : null;
  fold._trail = trail;
  fold.classList.toggle("shown", !!trail);
}
function renderConversation(shouldScroll = false) {
  const c = currentConversation();
  // 人在卷宗、分组页时（后台压缩收尾、关改问之类直接调到这里）：对话区藏着，量不出滚动位置，按「没有快照」走会把跟随置真；
  // 回到对话页时 render 会重画
  if (!c || view !== "chat") return;
  const snapshot = c.id === lastRenderedConvId ? scrollSnapshot() : scrollPositions.get(c.id);
  // 同一段对话原地重画（换主题、压缩收尾）时，正改着的标题不动
  if (c.id !== lastRenderedConvId || document.activeElement !== $("#chatTitle")) $("#chatTitle").textContent = c.title;
  renderChatMeta(c);
  renderWorkAuto();
  renderModelTriggers();
  const scrollHost = $("#chatScroll");
  scrollHost.classList.toggle(
    "generating",
    c.messages.some(message => message.status === "streaming")
  );
  // 切换对话时整列淡入（带轻微交错）；流式结束、主题切换等原地重绘则保持安静
  const converged = c.id !== lastRenderedConvId;
  lastRenderedConvId = c.id;
  scrollHost.classList.remove("converge");
  refreshNoteCounts(c);
  syncChatMessages(c, converged);
  // 按需接回另存的行迹再重画；已收起的纯思绪等人摊开才取（见 01-store/35-cold.js）。
  warmInView(c);
  if (converged) {
    const articles = scrollHost.querySelectorAll("#messages .message");
    scrollHost.classList.add("converge");
    articles.forEach((el, i) => el.style.setProperty("--converge-delay", `${Math.min(i * 35, 240)}ms`));
    clearTimeout(convergeTimer);
    convergeTimer = setTimeout(() => scrollHost.classList.remove("converge"), 1000);
  }
  const dry = conversationDry(c);
  $("#chatInput").disabled = dry;
  $("#chatInput").placeholder = dry ? t("余墨已尽，换个模型再续") : t("续言于此");
  renderSendButtons();
  if (shouldScroll || !snapshot) {
    followBottom = true;
    scrollLatestSoon();
  } else {
    restoreScrollPosition(snapshot);
    requestAnimationFrame(() => restoreScrollPosition(snapshot, { follow: false }));
  }
  // 主题、朱色或字体变了：留在原地的交互内容就地换色，不必重画整段
  const themeKey = vizThemeKey();
  if (themeKey !== lastVizThemeKey) {
    lastVizThemeKey = themeKey;
    rethemeHtmlApps($("#messages"));
  }
  renderOutline();
  updateContextGauge();
  // 换答、重答与切版本都从这里过：工作区记的改动跟着当前答复走，不必等整页 render（见 workSyncConversation）。
  workSyncConversation();
}
// 停在哪一页记在设置里：刷新后回到原处——正看着的那段对话、或卷宗；开机时由 boot 读回
function rememberPlace() {
  const s = store.settings,
    /** @type {{ view: "chat"|"library"|"groups", id: string }} */
    next = { view: view === "library" || view === "groups" ? view : "chat", id: view === "chat" ? currentId || "" : "" };
  if (s.lastView === next.view && (s.lastConversationId || "") === next.id) return;
  s.lastView = next.view;
  s.lastConversationId = next.id;
  saveStoreSoon();
}
function restorePlace() {
  const { lastView, lastConversationId } = store.settings;
  if (lastView === "library" || lastView === "groups") view = lastView;
  else if (lastConversationId && store.conversations.some(c => c.id === lastConversationId)) {
    currentId = lastConversationId;
    const c = currentConversation();
    c.unread = false;
  }
}
// 折起的前文只留带 ID 的壳；已经画过的原样收着。展示、跳转和对话重画都走同一条消息同步路径。
/** @param {Conversation} c */
function syncChatMessages(c, converged = false) {
  const host = $("#messages"),
    index = lastContextIndex(c.messages, { withSummary: true }),
    { added } = syncMessages(c, converged, c.showCompacted ? -1 : index);
  for (const node of added) {
    void loadThumbnails(node);
    renderEnhancements(node);
    decorateNoteAnchors(node);
  }
  syncActiveAnchor();
  for (const button of host.querySelectorAll(":scope > .context-divider > [data-toggle-compacted]")) {
    const own = index > 0 && button.parentElement.dataset.message === c.messages[index].id;
    button.classList.toggle("hidden", !own);
    button.setAttribute("aria-expanded", String(!!c.showCompacted));
    const label = c.showCompacted ? t("收起前文") : t("展开前文");
    if (button.textContent !== label) button.textContent = label;
  }
}
/** @param {Conversation} c */
function setCompactedOpen(c, open) {
  c.showCompacted = open;
  syncChatMessages(c);
  renderOutline();
}
// 有些跳转先在消息里找锚（问句里的旁注、行迹中的一步），得在查找子节点之前展开。
/** @param {Element} target */
function revealCompacted(target) {
  const c = currentConversation();
  if (c && target?.closest("#messages > .compacted")) setCompactedOpen(c, true);
}
/** @param {Message} message */
function compactedShellHtml(message) {
  if (message.role === "assistant") return assistantShellHtml(message);
  const id = escapeHtml(message.id);
  return message.role === "context"
    ? `<div class="context-divider${message.summary ? " has-summary" : ""}" data-message="${id}"></div>`
    : `<article class="message ${message.relay ? "relay" : "user"}" data-message="${id}"></article>`;
}
// 消息列表按 id 增量同步：没变的节点原样留下（图表、沙箱、展开状态都不动），只插入、替换或移除有变化的那几条。
// 回复就地重画（见 07-paint.js，画法是幂等的，正在写的那条也一样画）；用户消息、分隔与提示签名一变整条换。
// 只有会改变呈现的字段才算变化；展开/收起这类界面状态用户已经在页面上操作过了，不必因此重画
const UI_STATE_FIELDS = new Set(["toolsOpen", "toolsTouched", "reasoningOpen", "reasoningTouched", "firstThoughtOpen", "showCompacted"]);
/** @param {Message} message */
function messageSig(message, branch) {
  const density = message.role === "assistant" ? `${compactTrail()}|` : "";
  return `${density}${branch ? `${branch.at}/${branch.total}|` : ""}${editingMessageId === message.id ? `e${editingDropped.size}|` : ""}${noteCounts.get(message.id) || 0}|${JSON.stringify(message, (key, value) => (UI_STATE_FIELDS.has(key) ? undefined : value))}`;
}
/** @param {Conversation} c */
function syncMessages(c, converged, foldAt) {
  /** @type {Array<{ key: string, message?: Message, branch?: any, html?: string, side?: boolean, folded?: boolean }>} */
  const items = c.messages.map((message, index) =>
    index < foldAt ? { key: message.id, message, folded: true } : { key: message.id, message, branch: branchAt(c, index) }
  );
  if (compactingIds.has(c.id))
    items.push({
      key: "__compacting",
      html: `<div class="context-divider compacting" data-message="__compacting"><span>${t(`正在撮要前文…`)}</span></div>`
    });
  if (conversationDry(c))
    items.push({
      key: "__dry",
      html: `<div class="server-notice ended-notice" data-message="__dry"><span>${t(`此模型余墨已尽。更换模型或调高上限，即可在此续写。`)}</span><button type="button" class="outline-btn" data-pick-model>${t(`更换模型`)}</button></div>`
    });
  const result = syncNodes($("#messages"), items, converged);
  if (document.documentElement.classList.contains("work-mode") && !$("#messages").querySelector(".work-expanded")) closeExpandedWork();
  return result;
}
function syncNodes(host, items, converged) {
  const existing = new Map(),
    added = [],
    template = document.createElement("template");
  for (const node of host.children) if (node.dataset.message) existing.set(node.dataset.message, node);
  let cursor = host.firstElementChild;
  for (const item of items) {
    const node = existing.get(item.key);
    existing.delete(item.key);
    const sig = item.folded ? undefined : (item.html ?? messageSig(item.message, item.branch)),
      reply = item.message?.role === "assistant",
      changed = !item.folded && (!node || nodeSig.get(node) !== sig);
    let next = node;
    node?.classList.remove("is-new");
    if (!node || (!reply && changed)) {
      template.innerHTML = item.folded
        ? compactedShellHtml(item.message)
        : (item.html ?? (reply ? assistantShellHtml(item.message) : renderMessage(item.message, item.branch, item.side)));
      const full = template.content.firstElementChild;
      // 跳转方手里可能已握着这个壳；露出问句或分隔时，只补（或更新）里面的内容。
      if (node?.classList.contains("compacted")) {
        node.className = full.className;
        node.replaceChildren(...full.childNodes);
      } else next = full;
      if (!node && !converged && !item.folded) next.classList.add("is-new");
    }
    next.classList.toggle("compacted", !!item.folded);
    if (node && next !== node) {
      if (node === cursor) cursor = cursor.nextElementSibling;
      node.remove();
    }
    if (next === cursor) cursor = cursor.nextElementSibling;
    else host.insertBefore(next, cursor);
    if (item.folded) continue;
    if (next !== node || (!reply && changed) || !nodeSig.has(next)) {
      added.push(next);
      // 问句气泡挂上了才量得出截没截（见 25-bubble.js）
      if (!reply) watchBubbles(next);
    }
    // 先挂上再画：交互内容、开合动效都要在页上才量得准
    if (reply && (changed || item.message.status === "streaming"))
      paintAssistant(next, item.message, { side: !!item.side, branch: item.branch });
    nodeSig.set(next, sig);
  }
  // 游标之后全是没被点到名的旧节点（删掉的消息、重生成时截掉的尾巴、旧的收尾提示）
  while (cursor) {
    const stale = cursor;
    cursor = cursor.nextElementSibling;
    stale.remove();
  }
  return { added };
}
function vizThemeKey() {
  return `${document.documentElement.dataset.theme}|${cssVar("--accent")}|${cssVar("--body")}`;
}
/** @param {Message} message */
function noteMarkHtml(message) {
  const count = noteCounts.get(message.id) || 0;
  return count
    ? `<button class="note-mark" type="button" data-note-mark title="${t(`查看这条消息的旁注`)}">${t`注${count > 1 ? ` ${count}` : ""}`}</button>`
    : "";
}
// 用户消息与上下文分隔的整条 HTML；回复另有画法（见 07-paint.js）
/** @param {Message} message */
// 帮手的回报（或候到了：后台指令结束、时刻到）另起的一问：不是用户的话，画成一道细线——谁回来了，点名字开它的那一趟
// （候回到挂它的那一步；迟到的名后淡墨写迟了多久）。几条一起回来（桥接重启，几条后台同时止）每条一道，叠着排（设计稿/133 乙）
/** @param {Message} message */
function relayHtml(message, branch = null) {
  const line = (seal, inner = "") => `<div class="relay-line"><span class="seal sub-seal" aria-hidden="true">${seal}</span>${inner}</div>`,
    items = message.relay || [],
    lines = items.length
      ? items
          .map(item => {
            const { seal, name, gist } = relayLabel(item),
              tail = gist ? `<span class="relay-gist" title="${escapeHtml(gist)}">${escapeHtml(gist)}</span>` : "";
            return line(
              seal,
              item.kind
                ? `<button type="button" class="relay-name" data-relay-reveal="${escapeHtml(item.step)}" title="${escapeHtml(name)} · ${t(`回到所在一步`)}">${escapeHtml(name)}</button>${tail}`
                : `<button type="button" class="relay-name" data-relay-step="${escapeHtml(item.step)}" title="${escapeHtml(name)} · ${t(`查看经过`)}">${escapeHtml(name)}</button>`
            );
          })
          .join("")
      : line(t("遣"));
  return `<article class="message relay" data-message="${escapeHtml(message.id)}">${lines}${branch ? `<div class="message-actions has-branch">${branchNavHtml(branch)}</div>` : ""}</article>`;
}
function renderMessage(message, branch = null, side = false) {
  if (message.role === "context")
    return message.summary
      ? `<div class="context-divider has-summary" data-message="${escapeHtml(message.id)}"><details class="context-summary"><summary>${t`前文撮要 · ${escapeHtml(chineseNumber(message.compacted || 0, true))}条`}</summary><div class="context-summary-body">${renderMarkdown(message.summary)}</div></details><button type="button" class="context-toggle" data-toggle-compacted>${t(`展开前文`)}</button></div>`
      : `<div class="context-divider" data-message="${escapeHtml(message.id)}"><span>${t(`上下文由此重新开始`)}</span></div>`;
  if (message.role === "user" && message.relay) return relayHtml(message, branch);
  if (message.role === "user") {
    if (editingMessageId === message.id) {
      // 改问时附件也摆出来，可以去掉（如模型吃不下的图）；旁注里的改问不动附件，不摆
      const kept = side
        ? []
        : (message.attachments || []).filter(file => file.id && !quoteImageOf(file, message.quote) && !editingDropped.has(file.id));
      return `<article class="message user" data-message="${escapeHtml(message.id)}">${kept.length ? `<div class="sent-attachments">${kept.map(file => attachmentCard(file, null, false, true)).join("")}</div>` : ""}<div class="message-editor"><textarea class="message-edit-input">${escapeHtml(message.content)}</textarea><div class="edit-actions"><button class="message-action" data-action="cancel-edit">${t(`取消`)}</button><button class="message-action edit-save" data-action="save-edit">${t(`保存并重答`)}</button></div></div></article>`;
    }
    // 随引文的画面画在引文里（字在上、图在下，随问句靠右），不在件条里再列一回
    const listed = (message.attachments || []).filter(file => !quoteImageOf(file, message.quote)),
      shot = message.quote?.image && message.attachments?.some(file => quoteImageOf(file, message.quote));
    const files = listed.length
      ? `<div class="sent-attachments">${listed.map(file => attachmentCard(file, null, true)).join("")}</div>`
      : "";
    const quote = message.quote?.text
      ? `<div class="user-quote${shot ? " has-shot" : ""}" data-quote-source="${escapeHtml(message.quote.messageId || "")}"${message.quote.url ? ` data-quote-url="${escapeHtml(message.quote.url)}"` : ""} title="${t(`回到出处`)}">${shot ? `<span class="user-quote-text">${escapeHtml(message.quote.text)}</span>${quoteShotHtml(message.quote.image, message.quote.text)}` : escapeHtml(message.quote.text)}</div>`
      : "";
    return `<article class="message user" data-message="${escapeHtml(message.id)}">${side ? "" : noteMarkHtml(message)}${files}${quote}${message.content ? bubbleHtml(message.content) : ""}<div class="message-actions${branch ? " has-branch" : ""}">${branchNavHtml(branch)}${actionIcon("copy", t("复制消息"))}${actionIcon("edit", t("编辑消息"))}</div></article>`;
  }
  return assistantShellHtml(message);
}
// 正文开头带 <think>…</think> 的旧消息（导入或此前的版本）：渲染时按思考 + 正文拆开看，不改动存下的原文
// （拆法见 16-api.js 的 parseInlineThink：思考里提到标签本身的不算收尾）。新写的答复由 readSse 当场拆开（见 ingest），落到消息上就是分开的
function inlineThinkView(message) {
  const split =
    message.status !== "streaming" && !message.reasoning && typeof message.content === "string" ? parseInlineThink(message.content) : null;
  return split ? { ...message, ...split } : message;
}
/** @param {Message} message */
function assistantNoteHtml(message) {
  return message.status === "error"
    ? `<div class="message-error">${escapeHtml(message.error ? tr(message.error) : t("请求失败"))}</div>`
    : message.status === "interrupted"
      ? `<div class="resume-note">${message.error ? `${escapeHtml(tr(message.error).replace(/[。.\s]+$/, ""))}${LANG === "en" ? ". " : "。"}` : t("连接中断，")}${t(`已写的部分都在，可由此续写。`)}</div>`
      : "";
}
/** @param {Message} message */
function assistantActionsHtml(message) {
  // 动过文件的一答（记了检查点）：无论答完、停了、断了、出错，都可把目录退回到它开工前
  // 先前言里记下的（根是卷宗）不给退，见 80-checkpoint.js
  const rewind = message.checkpoint && message.checkpoint.root !== archiveDir() ? actionIcon("rewind", t("退回到这一答开工前")) : "";
  return message.status === "streaming"
    ? ""
    : message.status === "error"
      ? `${actionIcon("retry", t("重试"))}${rewind}`
      : message.status === "interrupted"
        ? `${message.content ? actionIcon("copy", t("复制已写的部分")) : ""}${actionIcon("resume", t("续写"))}${actionIcon("retry", t("从头重写"))}${rewind}`
        : `${actionIcon("copy", t("复制答复"))}${message.status === "stopped" && (message.content || message.steps?.length) ? actionIcon("resume", t("续写")) : ""}${actionIcon("regenerate", t("重新生成"))}${rewind}${actionIcon("note", t("旁注"))}${messageCostHtml(message)}`;
}
// 这一答耗了多少墨：各轮请求的用量之和（含帮手），接口报了用量就用实数，没报则按字数估。
// 只记数、不着朱：多轮的和与上下文大小无关，带工具的一答几乎都过万；上下文重不重只由右下角的计数按模型窗口判
/** @param {Message} message */
function messageCostHtml(message) {
  const n = Number(message.tokenCount) || 0;
  if (!n) return "";
  const prompt = Number(message.usage?.prompt_tokens) || 0,
    cached = Number(message.usage?.cached_tokens) || 0,
    hit = prompt && cached ? t`；提示里 ${Math.round((cached / prompt) * 100)}% 读自缓存` : "";
  return `<span class="message-cost" title="${t`这一答共耗约 ${formatTokens(n)} token`}${message.tokenEstimated ? t("（估算）") : ""}${hit}">${t`耗墨 ${message.tokenEstimated ? "≈ " : ""}${formatTokens(n)}`}</span>`;
}
// 一答收尾：就地画成定稿的样子（图表、沙箱、展开状态和滚动位置都原样保留，收笔时不再闪一下）；这条不在页上就整段重画
/**
 * @param {Conversation} conversation
 * @param {Message} assistant
 */
function finalizeAssistant(conversation, assistant) {
  const article = document.querySelector(`#messages [data-message="${CSS.escape(assistant.id)}"]`);
  if (!article) return renderConversation(followBottom);
  if (!article.classList.contains("compacted")) {
    paintAssistant(/** @type {HTMLElement} */ (article), assistant);
    nodeSig.set(article, messageSig(assistant, branchFor(assistant)));
  }
  $("#chatScroll").classList.remove("generating");
  renderHelperBar();
  if (followBottom) scrollLatestSoon();
}
// 下一帧贴底，但要问一句「这会儿还跟着吗」：一答开画的那一帧可能要排很久，
// 这期间人已经翻到别处（或点了引文跳过去）了，再照旧贴底就把人从他要去的地方拽回来。
function scrollLatestSoon() {
  requestAnimationFrame(() => followBottom && scrollBottom());
}
