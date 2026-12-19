// 言 · 对话数据：分叉、模型、草稿
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
/** @param {Profile} profile @returns {Message} */
function newAssistant(profile) {
  return { id: uid(), role: "assistant", content: "", timestamp: now(), status: "streaming", modelName: profile.name };
}
// 分叉：c.messages 始终是当前走的那条路；编辑或重答时被换下来的尾巴整段收进 c.forks（记下它接在哪条消息之后），随时可以切回来。
// 同一位置的几个版本 = 当前这条 + 接在同一位置的 forks，按首条消息的时间排序
/** @param {Conversation} c */
function allMessages(c) {
  return [...(c.messages || []), ...(c.forks || []).flatMap(fork => fork.messages || [])];
}
// 再加上旁注里的往来：数附件、找消息这类要一网打尽的用它
/** @param {Conversation} c */
function everyMessage(c) {
  return [...allMessages(c), ...(c.threads || []).flatMap(thread => thread.messages || [])];
}
/** @param {Conversation} c */
function forkTail(c, index) {
  const tail = c.messages.slice(index);
  if (!tail.length) return null;
  // 收起来的那几答派出的帮手还在后台做：回报已无处可落（落到新的这一版里就张冠李戴），一并停下，停了不回报
  const orphans = crewOf(c, tail);
  for (const box of orphans) {
    box.halted = true;
    box.controller.abort();
  }
  if (orphans.length) toast(t("旧答派出的帮手已停下"));
  // 旧答开的后台指令也一样：结束时无处可报，进程一并收掉
  releaseBackground(c, tail);
  c.messages = c.messages.slice(0, index);
  // 只剩一条报错或空白的消息就不值得留作版本
  if (tail.length === 1 && !tail[0].content && !tail[0].steps?.length) {
    void deleteAttachments(attachmentIds(tail));
    return null;
  }
  const fork = { id: uid(), parentId: c.messages[index - 1]?.id ?? null, messages: tail, createdAt: now() };
  (c.forks ||= []).push(fork);
  return fork;
}
/** @param {Conversation} c */
function branchesAt(c, index) {
  const parentId = c.messages[index - 1]?.id ?? null,
    current = c.messages[index];
  if (!current) return [];
  const list = [
    { forkId: null, first: current },
    ...(c.forks || [])
      .filter(fork => fork.parentId === parentId && fork.messages?.length)
      .map(fork => ({ forkId: fork.id, first: fork.messages[0] }))
  ];
  return list.sort((a, b) => String(a.first.timestamp).localeCompare(String(b.first.timestamp)));
}
/** @param {Conversation} c */
function branchAt(c, index) {
  const list = branchesAt(c, index);
  if (list.length < 2) return null;
  return { at: list.findIndex(item => item.forkId === null) + 1, total: list.length, list };
}
/**
 * @param {Conversation} c
 * @param {number} step 往前 / 往后一个版本（-1 / 1）
 */
function switchBranch(c, index, step) {
  const branch = branchAt(c, index);
  if (!branch) return;
  const target = branch.list[branch.at - 1 + step];
  if (!target || target.forkId === null) return;
  const fork = c.forks.find(item => item.id === target.forkId),
    tail = c.messages.slice(index),
    parentId = c.messages[index - 1]?.id ?? null;
  // 眼前这一版的帮手还在做：切走了它的回报会落进别的版本里
  if (crewOf(c, tail).length) return toast(t("这一版派出的帮手还在做，做完再切"));
  // 只收换下的这几答上的后台与定时（与重答同走 releaseBackground）；共用前文的候继续等。
  // 已排队的回报在递上前还会核对来源是否在当前版本（见 wakeWithReports）；收过候则提示用户。
  const released = releaseBackground(c, tail);
  const anchor = document.querySelector(`#messages [data-message="${CSS.escape(c.messages[index].id)}"]`),
    host = $("#chatScroll"),
    keepTop = anchor ? anchor.getBoundingClientRect().top - host.getBoundingClientRect().top : null;
  c.forks = c.forks.filter(item => item !== fork);
  if (tail.length) c.forks.push({ id: uid(), parentId, messages: tail, createdAt: now() });
  c.messages = [...c.messages.slice(0, index), ...fork.messages];
  c.updatedAt = now();
  editingMessageId = null;
  saveStore();
  renderConversation(false);
  if (released) toast(t("已请求停止这一版挂着的后台与定时"));
  // 面板里开着的旁注若注在被换下去的那几条上，退回目录（那里只列眼前这条路上的）
  if (sidePanelOpen()) renderSidePanel();
  // 切换后让这一条留在原来的位置，视线不用重新找
  const next = document.querySelector(`#messages [data-message="${CSS.escape(c.messages[index].id)}"]`);
  if (next && keepTop !== null) {
    followBottom = false;
    host.scrollTop += next.getBoundingClientRect().top - host.getBoundingClientRect().top - keepTop;
  }
}
function branchNavHtml(branch) {
  return branch
    ? `<span class="branch-nav"><button class="message-action" data-action="branch-prev" title="${t(`上一个版本`)}" aria-label="${t(`上一个版本`)}" ${branch.at <= 1 ? "disabled" : ""}>‹</button><span>${branch.at}/${branch.total}</span><button class="message-action" data-action="branch-next" title="${t(`下一个版本`)}" aria-label="${t(`下一个版本`)}" ${branch.at >= branch.total ? "disabled" : ""}>›</button></span>`
    : "";
}
function profiles() {
  return store.profiles;
}
// 此刻在用的模型：打开的对话用它自己记的；还没发出的新对话用欢迎页上挑的，没挑就照预设带的，再照默认。
// 默认模型（settings.activeProfileId）只是新对话的起手，不随打开哪段、换了什么而变
/** 这段对话用的模型：不给即眼前这段，欢迎页上是待发的那一档。后台叫醒的、正作答的那段未必是眼前这段，要把它传进来 @param {Conversation|null} [c] */
function activeProfile(c = currentConversation()) {
  const byId = id => (id && profiles().find(p => p.id === id)) || null;
  return (
    (c ? byId(c.profileId) : byId(pendingProfileId) || byId(presetOf(null)?.profileId)) ||
    byId(store.settings.activeProfileId) ||
    profiles()[0] ||
    null
  );
}
function currentConversation() {
  return store.conversations.find(c => c.id === currentId) || null;
}
function draftKey(id = currentId) {
  return id || NEW_DRAFT_ID;
}
/** @returns {Draft} */
function draftRecord(id = currentId) {
  return normalizeDraft(store.drafts?.[draftKey(id)]);
}
// 主输入框这一份稿的来处：对着哪个键、与配置对齐时是什么样、是哪一版（Draft.updatedAt）。
// 旁注那套同理（见 10-side-notes.js 的 syncSideDraftInput 与它的输入监听）
let mainDraftAt = "",
  mainDraftScope = null,
  mainDraftSynced = "",
  // 本页对每一份稿最后写下或对齐到的修订（键 → Draft.updatedAt）：寄出那一刻拿它认「存储里那份是不是别处换过的」
  draftRevisions = Object.create(null);
// 本页寄出后新打的续稿：别页换过共享草稿时不覆盖人家那份，另存在 store.drafts 的 tail:<页签>:<键> 下。
// 与正文草稿同一条生命周期：随配置写盘、别页同步、复制迁移跟着走，换到别的存储根时随 store.drafts 一并清掉。
// 只有写它的那个页签（TAB_ID，刷新不变）认它：别页的输入框显示共享草稿，既不显示、也不改写别页的续稿
/** 某一键在本页签的续稿在 store.drafts 里的键 @param {string} key */
function tailKey(key) {
  return `${TAIL_DRAFT_PREFIX}${TAB_ID}:${key}`;
}
/** 一格 tail 键说的是哪一对话（不是 tail 键即 null）：tail:<页签>:<键>；旧版无页签的 tail:<键> 也算 @param {string} at @returns {string|null} */
function tailKeyOf(at) {
  if (!at.startsWith(TAIL_DRAFT_PREFIX)) return null;
  const rest = at.slice(TAIL_DRAFT_PREFIX.length),
    cut = rest.indexOf(":");
  return cut < 0 ? rest : rest.slice(cut + 1);
}
/** 本页签某一键未寄出的续稿（没有即 undefined） @param {string} key @returns {Draft | undefined} */
function tailDraft(key) {
  const draft = store.drafts?.[tailKey(key)];
  return draft ? normalizeDraft(draft) : undefined;
}

/** 记下本页签某一键未寄出的续稿（空的即删） @param {string} key @param {Draft} draft */
function putTailDraft(key, draft) {
  store.drafts ||= {};
  const at = tailKey(key);
  if (draft.text || draft.attachments.length || draft.quote)
    store.drafts[at] = { text: draft.text, attachments: draft.attachments, quote: draft.quote ?? null, updatedAt: now() };
  else delete store.drafts[at];
  saveStoreSoon();
}
/** 忘掉本页签某一键未寄出的续稿 @param {string} key */
function dropTailDraft(key) {
  const at = tailKey(key);
  if (!store.drafts || !(at in store.drafts)) return;
  delete store.drafts[at];
  saveStoreSoon();
}
// 所有页签留在某一键上的续稿：删对话、清空时连同别页的尾稿与附件一并照看
/** @param {string} key @returns {Draft[]} */
function tailDrafts(key) {
  const out = [];
  for (const [at, value] of Object.entries(store.drafts || {})) if (tailKeyOf(at) === key) out.push(normalizeDraft(value));
  return out;
}
/** 令所有页签都忘掉某一键的续稿（对话删了、清空时） @param {string} key */
function dropTailDrafts(key) {
  let any = false;
  for (const at of Object.keys(store.drafts || {}))
    if (tailKeyOf(at) === key) {
      delete store.drafts[at];
      any = true;
    }
  if (any) saveStoreSoon();
}
// 关掉的页签留下 tail:<页签>:<键> 续稿：页签已结束（Web Lock「yan-tab:<号>」已放开），本页读不到、也永远看不见。
// 把它收成无页签旧续稿 tail:<键>，走同一道「取回旧续稿」入口，不静默删掉用户打的字。
// 同一键有几格死页签续稿时取最新的一格（其余原样留着，不丢字）；该键已有旧续稿格时不盖。
// 列不出活页签（没有 Web Locks，或查询失败）时整件事不做：分不清哪格是死页签，宁可原样留着。
async function adoptOrphanTails() {
  const locks = typeof navigator === "undefined" ? null : navigator.locks;
  if (typeof locks?.query !== "function" || !store.drafts) return 0;
  let held;
  try {
    held = (await locks.query())?.held || [];
  } catch {
    return 0;
  }
  const live = new Set([TAB_ID]);
  for (const lock of held) {
    const name = String(lock?.name || "");
    if (name.startsWith(TAB_LOCK_PREFIX)) live.add(name.slice(TAB_LOCK_PREFIX.length));
  }
  const newest = new Map();
  let pruned = 0;
  for (const [at, value] of Object.entries(store.drafts)) {
    if (!at.startsWith(TAIL_DRAFT_PREFIX)) continue;
    const rest = at.slice(TAIL_DRAFT_PREFIX.length),
      cut = rest.indexOf(":");
    if (cut < 0) continue;
    const tab = rest.slice(0, cut),
      key = rest.slice(cut + 1);
    if (!key || key.includes(":") || live.has(tab)) continue;
    const draft = normalizeDraft(value);
    if (!draft.text && !draft.attachments.length && !draft.quote) {
      delete store.drafts[at];
      pruned++;
      continue;
    }
    const prev = newest.get(key);
    if (!prev || Number(draft.updatedAt || 0) > Number(prev.draft.updatedAt || 0)) newest.set(key, { at, draft });
  }
  let adopted = 0;
  for (const [key, { at, draft }] of newest) {
    const oldAt = TAIL_DRAFT_PREFIX + key;
    if (store.drafts[oldAt]) continue;
    store.drafts[oldAt] = { ...draft, updatedAt: draft.updatedAt || now() };
    delete store.drafts[at];
    adopted++;
  }
  if (!adopted && !pruned) return 0;
  saveStoreSoon();
  if (adopted) renderOldTail();
  return adopted;
}
// #626 留下的旧续稿：键是 tail:<键>（没有页签，新的带页签是 tail:<页签>:<键>）。升级之后本页签读不到它——
// 那头是往日的页签名号——也不该自动塞进输入框（会盖了正在打的字、或挡下别页的共享草稿），按需由「取回旧续稿」搬成本页签的续稿。
// 本页签已经有自己的续稿（后来打的、更新的一份）时不算可取：旧稿不许盖掉新稿
/** 这一键可取的 #626 无页签旧续稿（没有、或本页已有自己的续稿即 undefined） @param {string} key @returns {Draft | undefined} */
function oldTailDraft(key) {
  if (!key || key.includes(":")) return undefined;
  if (tailDraft(key)) return undefined;
  const draft = store.drafts?.[TAIL_DRAFT_PREFIX + key];
  return draft ? normalizeDraft(draft) : undefined;
}
/** 取回这一键的旧续稿：搬成本页签的续稿、删掉旧格；眼前正看着这一键时输入框也换成它 @param {string} [key] @returns {boolean} */
function takeOldTail(key = draftKey()) {
  // 备寄期间不取（入口也已禁用）：寄出按点发送那一刻的稿相减，这时取回的旧稿会被剪掉刚发出的那段开头
  if (sendPreparing) return false;
  const draft = oldTailDraft(key);
  if (!draft) return false;
  delete store.drafts[TAIL_DRAFT_PREFIX + key];
  putTailDraft(key, draft);
  if (key === draftKey()) {
    applyDraftExtras(draft);
    const input = currentConversation() ? $("#chatInput") : $("#welcomeInput");
    if (input) {
      input.value = draft.text;
      grow(input);
    }
    markDraftSynced(input);
  }
  renderOldTail();
  // 取回的稿写进输入框不走 input 事件：发送印的「空 / 有稿」与禁用状态要在这里刷一回
  renderSendButtons();
  return true;
}
// 输入框前那一行「取回旧续稿」：有旧稿才出现（不自动填进框里，也不动共享草稿）；备寄期间禁用，寄完恢复
function renderOldTail() {
  const has = !!oldTailDraft(draftKey());
  for (const el of document.querySelectorAll("[data-take-old-tail]")) {
    el.classList.toggle("hidden", !has);
    el.disabled = sendPreparing;
  }
}
// 草稿的内容：话、案上的件、引文。与上一次对齐时一样，就是这一页没动过它
/** @param {string} text @param {Array<{ id?: string, name?: string }>} attachments @param {{ text?: string }|null} [quote] */
function draftSignature(text, attachments, quote) {
  return JSON.stringify([text, attachments.map(file => file.id || file.name || ""), quote?.text || ""]);
}
/** 记下眼前这一份为「没动过」的基准 @param {{ value?: string }|null} input */
function markDraftSynced(input) {
  mainDraftAt = draftKey();
  mainDraftScope = bootstrap.store;
  mainDraftSynced = draftSignature(input?.value || "", pendingAttachments, pendingQuote);
  // 只有输入框此刻与存储里那一份一致，才算对齐到了这一版。正在打字、没采用别页那份时不算：
  // 那一份仍是要保住的别人的稿，寄出时整份留着
  const stored = store.drafts?.[mainDraftAt];
  if (!tailDraft(mainDraftAt) && (input?.value || "") === String(stored?.text ?? "")) noteDraftRevision(mainDraftAt);
}
// 记下本页对这一键已经写下/对齐到的修订
function noteDraftRevision(key) {
  draftRevisions[key] = String(store.drafts?.[key]?.updatedAt || "");
}
// 这一稿此刻在存储里的那份是不是别处换过的：修订与本页对这一键最后写下/对齐到的那一版对不上，就是人家新写的一份。
// 按每一个键各自记，不靠一个全局开关——换过对话、寄出的还是先前那一键时照样认得出；
// 自己写下或同步过来的那份在 markDraftSynced 里记过修订，不会被当成外来的
function draftReplaced(key) {
  const revision = String(store.drafts?.[key]?.updatedAt || "");
  return !!tailDraft(key) || (!!revision && revision !== (draftRevisions[key] ?? ""));
}
function persistDraft() {
  const input = currentConversation() ? $("#chatInput") : $("#welcomeInput"),
    key = draftKey(),
    text = input?.value || "",
    attachments = pendingAttachments.map(file => ({ ...file }));
  // 这一页一个字也没添、案上也没多没少：输入框里放的是别处同步来的稿（或它还没跟上），别拿它去删掉、盖掉存储里那一份
  if (mainDraftScope === bootstrap.store && key === mainDraftAt && draftSignature(text, attachments, pendingQuote) === mainDraftSynced)
    return;
  if (tailDraft(key)) {
    putTailDraft(key, { text, attachments, quote: pendingQuote });
    markDraftSynced(input);
    // 本页续稿清空后，这一键的无页签旧稿又变得可取：入口随之露出来
    if (!tailDraft(key)) renderOldTail();
    return;
  }
  store.drafts ||= {};
  if (text || attachments.length || pendingQuote) store.drafts[key] = { text, attachments, quote: pendingQuote, updatedAt: now() };
  else delete store.drafts[key];
  markDraftSynced(input);
  saveStoreSoon();
}
// 配置同步可能带回另一页刚写的稿（见 adoptConfig）。聚焦时只保护正在输入的文字；
// 附件和引文仍要对齐，否则继续打字或发送会带回刚在别页移除的内容。
function syncMainDraftInput() {
  if (mainDraftScope !== bootstrap.store || !mainDraftAt) return;
  const key = draftKey(),
    input = currentConversation() ? $("#chatInput") : $("#welcomeInput");
  if (!input || key !== mainDraftAt) return;
  // 有本页没寄完的稿，连同它的附件和引文保留；其余情况照常采用共享草稿。
  const draft = tailDraft(key) ?? draftRecord();
  if (input.value !== draft.text && document.activeElement !== input) {
    input.value = draft.text;
    grow(input);
  }
  if (JSON.stringify([pendingAttachments, pendingQuote]) !== JSON.stringify([draft.attachments, draft.quote])) applyDraftExtras(draft);
  markDraftSynced(input);
  renderOldTail();
}
/** @param {Draft} draft */
function applyDraftExtras(draft) {
  pendingAttachments = draft.attachments.map(file => ({ ...file }));
  // 欢迎页也有引文框（游目圈点可引进新对话），草稿里有就照样放回
  pendingQuote = draft.quote;
  renderQuote();
  // 案上那几件也一并画：renderQuote 只在「引文撤了」时才顺手重画附件条，收尾把补言放回案上这条路不走整页 render，
  // 少这一下就是「话回来了、附件条里没有它」，而下一问照样会把它送出去（见 10-send.js 的 putBack）
  renderAttachments();
}
function restoreDraft() {
  if (view !== "chat") return;
  const draft = tailDraft(draftKey()) ?? draftRecord();
  applyDraftExtras(draft);
  const input = currentConversation() ? $("#chatInput") : $("#welcomeInput");
  if (!input) return;
  input.value = draft.text;
  grow(input);
  markDraftSynced(input);
  renderOldTail();
}
function clearDraft(id = currentId) {
  store.drafts ||= {};
  dropTailDrafts(draftKey(id));
  delete store.drafts[draftKey(id)];
  // 这一段里的旁注草稿一并清：键里带着对话 id
  for (const key of Object.keys(store.drafts)) if (key.startsWith(`${SIDE_DRAFT_PREFIX}${id}:`)) delete store.drafts[key];
  renderOldTail();
}
