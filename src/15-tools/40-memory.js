// 言 · 录（记忆）与旧谈：都在浏览器里完成，不经桥接，也不需确认——每一步都在行迹里显示，记忆在设置页可改可删。
// remember 只给主模型：记忆一类一份，写的是那一类改后的全文；按本答读到的版本核对（见 11-memory.js）。
// 查旧谈、读旧谈常给：翻的是自己的对话，与记忆开不开无关
const CONVERSATION_MESSAGE_CHARS = 1500; // read_conversation 每条消息最多给这么多字
// 同工具结果截断口径：不能把交给模型的半份正文当作整类已读。
function memoryReadReceipt(category, item, content, updates) {
  if (content.length <= TOOL_RESULT_CHARS) {
    updates?.set(category, memoryStamp(item));
    return content;
  }
  return "此类正文超过单次工具结果上限，以下只给开头；可以按标题翻阅，整类改写前请在设置中拆分此类。\n\n" + content;
}
defineTool({
  name: "remember",
  group: "memory",
  label: t("记入"),
  offer: ctx => memoryOn(ctx.conversation),
  mainOnly: true,
  sideEffect: true,
  async run(step, args, { memory, memoryUpdates, conversation }) {
    const category = cleanMemoryCategory(args.category);
    step.title = category;
    if (!memoryOn(conversation)) return { ok: false, content: "记忆已关闭，没有写入。", display: "未写入" };
    if (!memory) return { ok: false, content: "本答未带入记忆，没有写入。", display: "未写入" };
    const item = memoryOf(category),
      stamp = memoryStamp(item);
    if ((memory.get(category) || "") !== stamp) {
      const reason = item && !memory.has(category) ? "本答尚未完整读取" : "在本答读入后已变化",
        content = `「${category}」${reason}，没有写入。以下是最新内容：\n${item ? item.text : "（此类已删去）"}`;
      return {
        ok: false,
        content: memoryReadReceipt(category, item, content, memoryUpdates),
        display: "记忆已变化"
      };
    }
    if (!memoryFormatOk(cleanMemoryText(args.text))) {
      return { ok: false, content: "每条记忆用【标题】开头，接正文；空串仍是删去此类。未写入，请整理格式后重试。", display: "未写入" };
    }
    const did = writeMemory(category, args.text),
      wanted = memoryStamp(memoryOf(category));
    memoryUpdates?.set(category, wanted);
    // 即使本页没有变化，也须确认此前未落盘的记忆；删空后重试同理。
    notePendingMemory(category);
    if (did) saveStore();
    const flushed = await flushConfig(),
      clash = takeMemoryClash(category),
      current = memoryOf(category);
    // 落盘等待期间，本页其他对话或设置也可能改过这一类。
    if (clash !== null || memoryStamp(current) !== wanted) {
      memoryUpdates?.delete(category);
      const content = `「${category}」在别处改过，没有写入。请以以下最新内容为基础重新修改：\n${current?.text || "（此类已删去）"}`;
      refreshMemorySettings();
      return {
        ok: false,
        content: memoryReadReceipt(category, current, content, memoryUpdates),
        display: "记忆已变化"
      };
    }
    refreshMemorySettings();
    if (did === "delete") {
      // 删除后的 memoryOf(category) 已经是 null；不能套用下面更新分支的 .text，
      // 也不能在桥接尚未落盘时宣称「已删去」。
      if (!flushed)
        return {
          ok: false,
          content: `「${category}」本页已移除，但还没写进存储目录（会自动重试），不能当作已经删去。`,
          display: "待落盘"
        };
      return { ok: true, content: t`已删去「${category}」`, display: "删去" };
    }
    if (!did) {
      // 同样是「本页没变」，写与删要分开说：写可以说本页已对，删在落盘前不能宣称已删去。
      if (!flushed)
        return args.text.trim()
          ? { ok: true, content: `「${category}」本页没有变，但还没写进存储目录（会自动重试）。`, display: "待落盘" }
          : { ok: false, content: `「${category}」本页已移除，但还没写进存储目录（会自动重试），不能当作已经删去。`, display: "待落盘" };
      return { ok: true, content: t`「${category}」没有变`, display: "未变" };
    }
    if (!flushed)
      return {
        ok: true,
        content: `「${category}」本页已改好，但还没写进存储目录（会自动重试）。这一答里按新内容算，别当它已经存住。\n${memoryOf(category).text}`,
        display: "待落盘"
      };
    return { ok: true, content: `已写入「${category}」\n${memoryOf(category).text}`, display: did === "add" ? "新起" : "" };
  }
});

// 翻记忆复用原登记及行迹画法；按标题翻片段，按类翻全文才能作为整类覆盖的依据。
defineTool({
  name: "recall",
  group: "memory",
  label: t("翻记忆"),
  mainOnly: true,
  lookup: true,
  parallel: true,
  offer: ctx => memoryOn(ctx.conversation) && store.memory.items.length > 0,
  run(step, args, { conversation, memoryUpdates }) {
    if (!memoryOn(conversation)) return { ok: false, content: "记忆已关闭。", display: "未读取" };
    const category = cleanMemoryCategory(args.category),
      title = String(args.title || "").trim(),
      item = memoryOf(category);
    step.title = title ? category + " · " + title : category;
    if (!item) return { ok: false, content: "没有这类记忆。", display: "未找到" };
    if (!title) {
      const content = "「" + category + "」\n" + item.text;
      return { ok: true, content: memoryReadReceipt(category, item, content, memoryUpdates), display: "" };
    }
    const hits = memoryEntries(item.text).filter(entry => entry.title === title);
    return hits.length
      ? { ok: true, content: hits.map(entry => entry.text).join("\n\n"), display: "" }
      : { ok: false, content: "没有这个标题，请按类翻阅。", display: "未找到" };
  }
});
// 忘却旧行迹仍有画法，删一类只走 remember 写空。
defineTool({ name: "forget", group: "memory", label: t("忘却"), offer: false });

// 查旧谈：同一工作目录的执事对话排在前面，其余按新近
defineTool({
  name: "search_conversations",
  group: "memory",
  label: t("查旧谈"),
  lookup: true,
  parallel: true,
  sources: step => (step.results || []).map(hit => ({ talk: hit.conversationId, title: hit.title, date: hit.date })),
  // 不给关键词即按时间列最近的几段（同 Claude 的 recent_chats）：「上回我们说到哪了」不必先猜一个词
  run(step, args, { conversation }) {
    const terms = keywordTerms(args.query);
    step.title = String(args.query || "").trim() || t("最近的对话");
    const limit = clampNumber(Number(args.limit), 8, 1, 20),
      sameRepo = c => isWork(conversation) && isWork(c) && c.workdir === conversation.workdir,
      hits = [];
    for (const c of [...store.conversations].sort(
      (a, b) => Number(sameRepo(b)) - Number(sameRepo(a)) || String(b.updatedAt).localeCompare(String(a.updatedAt))
    )) {
      if (c.id === conversation.id) continue;
      const lines = c.messages.filter(m => (m.role === "user" || m.role === "assistant") && m.content);
      if (terms.length && !hitsAll(c.title, lines, terms)) continue;
      // 片段：命中的那一句前后；列最近的则取头一问的开头
      const hit = terms.length ? lines.find(m => m.content.toLowerCase().includes(terms[0])) : lines.find(m => m.role === "user"),
        text = String(hit?.content || "").replace(/\s+/g, " ");
      const at = terms.length ? Math.max(0, text.toLowerCase().indexOf(terms[0]) - 40) : 0,
        snippet = text ? `${at ? "…" : ""}${text.slice(at, at + 120)}${at + 120 < text.length ? "…" : ""}` : "";
      hits.push({
        id: c.id,
        title: c.title,
        date: String(c.updatedAt || c.createdAt).slice(0, 10),
        count: lines.length,
        snippet,
        repo: isWork(c) ? (sameRepo(c) ? t("同一目录") : t`执事：${c.workdir}`) : ""
      });
      if (hits.length >= limit) break;
    }
    step.results = hits.map(hit => ({ title: hit.title, snippet: hit.snippet, conversationId: hit.id, date: hit.date }));
    return {
      ok: true,
      content: hits.length
        ? hits
            .map(
              hit =>
                t`[${hit.id}] ${hit.date}「${hit.title}」共 ${hit.count} 条${hit.repo ? `（${hit.repo}）` : ""}${hit.snippet ? `\n  ${hit.snippet}` : ""}`
            )
            .join("\n")
        : t("此前的对话里没有命中"),
      display: `${hits.length} 段`
    };
  }
});

defineTool({
  name: "read_conversation",
  group: "memory",
  label: t("翻旧谈"),
  lookup: true,
  parallel: true,
  sources: step => (step.conversationId ? [{ talk: step.conversationId, title: step.title, date: step.date, read: true }] : []),
  run(step, args, { conversation }) {
    const c = store.conversations.find(item => item.id === args.id);
    step.title = c ? c.title : args.id;
    if (!c) return { ok: false, content: t("没有这段对话，id 以 search_conversations 的结果为准"), display: "未找到" };
    step.conversationId = c.id;
    step.date = c.updatedAt || c.createdAt;
    if (c.id === conversation.id) return { ok: false, content: t("这是当前对话，无需读取"), display: "当前对话" };
    const lines = c.messages.filter(m => (m.role === "user" || m.role === "assistant") && (m.content || m.attachments?.length));
    const offset = Math.max(1, Math.floor(Number(args.offset) || 1)),
      charOffset = Math.max(1, Math.floor(Number(args.char_offset) || 1)),
      limit = args.char_offset == null ? Math.floor(clampNumber(Number(args.limit), 40, 1, 100)) : 1,
      slice = lines.slice(offset - 1, offset - 1 + limit);
    const body = slice
      .map((m, i) => {
        const text = String(m.content || t("（附件）")).trim();
        let start = Math.min(text.length, charOffset - 1);
        if (/[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(start - 1, start + 1))) start--;
        let end = Math.min(text.length, start + CONVERSATION_MESSAGE_CHARS);
        if (/[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(end - 1, end + 1))) end--;
        const part = text.slice(start, end),
          more = end < text.length ? `…（本条共 ${text.length} 字符，续读 offset=${offset + i}, char_offset=${end + 1}）` : "";
        return `${offset + i}. 【${m.role === "user" ? t("用户") : t("助手")}】${start ? `［从字符 ${start + 1} 起］` : ""}${part}${more}`;
      })
      .join("\n\n");
    const end = offset - 1 + slice.length;
    return {
      ok: true,
      content: t`「${c.title}」${String(c.createdAt).slice(0, 10)}${isWork(c) ? t` · 执事：${c.workdir}` : ""}，共 ${lines.length} 条，此为第 ${offset}–${end} 条${end < lines.length ? t`；后面还有 ${lines.length - end} 条` : ""}\n\n${body || t("（这段对话没有正文）")}`,
      display: `${slice.length} 条`
    };
  }
});
