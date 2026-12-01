// 言 · 录（记忆）与旧谈：都在浏览器里完成，不经桥接，也不需确认——每一步都在行迹里显示，记忆在设置页可改可删。
// remember 只给主模型：记忆一类一份，写的是那一类改后的全文；按本答读到的版本核对（见 11-memory.js）。
// 查旧谈、读旧谈常给：翻的是自己的对话，与记忆开不开无关
const CONVERSATION_MESSAGE_CHARS = 1500; // read_conversation 每条消息最多给这么多字
// 同工具结果截断口径：装得下一整份才算读过；装不下只给开头、不记已读，免得把半份正文当作读过。
// token 是本答记下的已读凭据（这一类整份的版本，或按条记的那几条）；交回「此类已删去」时给空串，
// 表示模型已知道这一类没了，下一次可以当新类写
function memoryReadReceipt(category, token, content, updates) {
  if (content.length <= TOOL_RESULT_CHARS) {
    updates?.set(category, token);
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
      seen = memory.get(category) || "";
    // 读全了才许改写：整类给过，或分几次按标题把每一条都读到了（见 memoryReadEnough）
    if (!memoryReadEnough(item, seen)) {
      const reason = !item ? "在本答读入后已变化" : !seen ? "本答尚未完整读取" : "本答尚未读完，或读入之后又变了",
        content = `「${category}」${reason}，没有写入。以下是最新内容：\n${item ? item.text : "（此类已删去）"}`;
      return {
        ok: false,
        content: memoryReadReceipt(category, item ? memoryStamp(item) : "", content, memoryUpdates),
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
        content: memoryReadReceipt(category, current ? memoryStamp(current) : "", content, memoryUpdates),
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

// 翻记忆复用原登记及行迹画法。按类翻，超出一回能交回的字数时先列全部标题、再给尽量多的几条；
// 按标题翻给那一条的全文。读到哪些条就记哪些条，分几次读齐也能整类改写（见 11-memory.js 的 memoryReadEnough）。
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
    const entries = memoryEntries(item.text);
    if (!title) {
      const whole = "「" + category + "」\n" + item.text;
      if (whole.length <= TOOL_RESULT_CHARS) {
        memoryUpdates?.set(category, memoryStamp(item));
        return { ok: true, content: whole, display: "" };
      }
      // 超出一回能交回的字数：先列全部标题，再按顺序尽量多给几条完整正文——记住的只有真给出去的那几条，
      // 余下的按标题再翻。余下的并不妨碍改写，读齐一次或分几次都算读全
      const outline = entries.map(entry => "· " + (entry.title || "（开头未分条）")).join("\n"),
        room = TOOL_RESULT_CHARS - outline.length - 240;
      let body = "";
      const kept = [];
      for (const entry of entries) {
        if (body.length + entry.text.length + 2 > room) break;
        body += "\n\n" + entry.text;
        kept.push(entry);
      }
      if (kept.length) memoryUpdates?.set(category, memoryEntryToken(item, kept));
      const rest = entries.length - kept.length;
      return {
        ok: true,
        content:
          `「${category}」共 ${entries.length} 条，正文超过单次工具结果上限（${TOOL_RESULT_CHARS} 字）。\n\n${outline}` +
          body +
          (rest ? `\n\n（余下 ${rest} 条未给出；按标题翻阅可逐条取，分几次读齐也能改写这一类）` : ""),
        display: `${kept.length}/${entries.length} 条`
      };
    }
    const hits = entries.filter(entry => entry.title === title);
    if (!hits.length) return { ok: false, content: "没有这个标题，请按类翻阅。", display: "未找到" };
    const content = hits.map(entry => entry.text).join("\n\n");
    if (content.length <= TOOL_RESULT_CHARS) {
      memoryUpdates?.set(category, memoryEntryToken(item, hits));
      return { ok: true, content, display: "" };
    }
    return {
      ok: true,
      content:
        "［这一条超过单次工具结果上限，下面只给开头，不算读过；改写这一类前请先在设置中把它拆细，或按别的标题取］\n\n" +
        content.slice(0, TOOL_RESULT_CHARS),
      display: ""
    };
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
