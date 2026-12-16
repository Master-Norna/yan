// 言 · 本地存储 · 附件原件：存储根的 附件/ 与本机 IndexedDB 暂存
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
const FILE_DB_NAME = "yan-chat-files-v1";
const FILE_STORE_NAME = "attachments";
let fileDbPromise = null;
function openFileDb() {
  if (fileDbPromise) return fileDbPromise;
  fileDbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(FILE_DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(FILE_STORE_NAME, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || Error(t("附件存储不可用")));
  });
  return fileDbPromise;
}
async function fileStoreRequest(mode, action) {
  return dbRequest(await openFileDb(), FILE_STORE_NAME, mode, action);
}
// 旧版只有附件 id；将旧键归到升级前记住的根，新暂存以根和 id 联合寻址。
const LEGACY_ATTACHMENT_ROOT_KEY = "yan-legacy-attachment-root";
let legacyAttachmentRoot = "";
function legacyAttachmentOwner() {
  if (legacyAttachmentRoot) return legacyAttachmentRoot;
  try {
    legacyAttachmentRoot =
      localStorage.getItem(LEGACY_ATTACHMENT_ROOT_KEY) || localStorage.getItem(STORE_ROOT_KEY) || bootstrap.store?.root || "";
    if (legacyAttachmentRoot) localStorage.setItem(LEGACY_ATTACHMENT_ROOT_KEY, legacyAttachmentRoot);
  } catch {
    legacyAttachmentRoot ||= bootstrap.store?.root || "";
  }
  return legacyAttachmentRoot;
}
function attachmentSpillKey(root, id) {
  return root ? "@" + JSON.stringify([root, id]) : id;
}
function attachmentSpillId(key, root) {
  if (typeof key !== "string") return "";
  if (!key.startsWith("@")) return root === legacyAttachmentOwner() ? key : "";
  try {
    const pair = JSON.parse(key.slice(1));
    return pair[0] === root && typeof pair[1] === "string" ? pair[1] : "";
  } catch {
    return "";
  }
}
async function readAttachmentSpill(id, root) {
  const key = attachmentSpillKey(root, id);
  let record = await fileStoreRequest("readonly", db => db.get(key)).catch(() => null);
  if (!record && key !== id && root === legacyAttachmentOwner()) {
    record = await fileStoreRequest("readonly", db => db.get(id)).catch(() => null);
  }
  return record ? { ...record, id } : null;
}
async function copyAttachmentSpills(from, to) {
  if (!from || !to || from === to) return;
  try {
    const keys = await fileStoreRequest("readonly", db => db.getAllKeys());
    for (const key of keys) {
      const id = attachmentSpillId(key, from);
      if (!id) continue;
      const record = await fileStoreRequest("readonly", db => db.get(key));
      if (!record) continue;
      const next = attachmentSpillKey(to, id);
      if (!(await fileStoreRequest("readonly", db => db.get(next)))) {
        await fileStoreRequest("readwrite", db => db.add({ ...record, id: next })).catch(() => {});
      }
    }
  } catch {}
}
// ---------- 附件原件 ----------
// 落在存储根的 附件/（与对话、卷宗、配置同在一处，几个浏览器共用，复制即备份；见 server/files.js）；
// 落盘不成时暂存进这台浏览器的 IndexedDB；确认目录已有原件或补传成功后才清表（见 settleAttachmentStore）。
// 读的时候先问目录，目录里没有再翻表——迁过去之前的旧件也读得到
const attachmentCache = new Map();
let attachmentCacheSize = 0,
  attachmentCacheScope = null;
function alignAttachmentCache() {
  if (attachmentCacheScope === bootstrap.store) return;
  attachmentCache.clear();
  thumbCache.clear();
  attachmentCacheSize = 0;
  attachmentCacheScope = bootstrap.store;
}
// 最近读过的几件留在内存里：每发一问都要把历史里的附件翻一遍，不必回回经桥接取整份原件
function cacheAttachment(record) {
  alignAttachmentCache();
  if (!record?.id) return;
  uncacheAttachment(record.id);
  const size = attachmentRecordSize(record);
  if (size > 16 * MB) return;
  attachmentCache.set(record.id, record);
  attachmentCacheSize += size;
  for (const [id] of attachmentCache) {
    if (attachmentCacheSize <= 64 * MB) break;
    uncacheAttachment(id);
  }
}
function uncacheAttachment(id) {
  alignAttachmentCache();
  const record = attachmentCache.get(id);
  if (!record) return;
  attachmentCache.delete(id);
  attachmentCacheSize -= attachmentRecordSize(record);
}
function attachmentRecordSize(record) {
  return String(record.data || "").length + String(record.rawData || "").length + String(record.extractedText || "").length;
}
// body：原件（置入的 File）；没给的照 record.data 现做——文本附件的 data 是正文，别的是 data: URL。
// 上传不成而改存浏览器时才把 File 读成 data；导入若碰到换根则中止，不转作浏览器暂存。
/** @param {Record<string, any>} record @param {Blob|null} [body] @param {string} [files] 预期附件目录（导入使用） */
async function putAttachment(record, body = null, files = "", { onlyIfMissing = false } = {}) {
  const scope = bootstrap.store,
    root = scope?.root || legacyAttachmentOwner(),
    expected = files || bootstrap.work?.files || scope?.files || "";
  uncacheAttachment(record?.id);
  try {
    await uploadAttachment(record, body, expected, onlyIfMissing);
    if (scope !== bootstrap.store) throw new DOMException("存储位置已变化", "AbortError");
    return "disk";
  } catch (error) {
    if (files && attachmentStoreMoved(error)) throw error;
  }
  const data = record.data ?? (body ? await readFile(body, record.kind === "text" ? "text" : "data") : undefined),
    rawData = record.rawData ?? (body && record.kind === "text" ? await readFile(body, "data") : undefined);
  const spill = { ...record, data, ...(rawData !== undefined ? { rawData } : {}), id: attachmentSpillKey(root, record.id) };
  await fileStoreRequest("readwrite", db => db.put(spill));
  if (scope !== bootstrap.store) throw new DOMException("存储位置已变化", "AbortError");
  return "browser";
}
/** @param {Record<string, any>} record @param {Blob|null} [body] @param {string} [files] @param {boolean} [onlyIfMissing] */
function uploadAttachment(record, body = null, files = "", onlyIfMissing = false) {
  const { data: _data, rawData: _rawData, ...meta } = record;
  return bridgeUpload(
    "/api/files/put",
    { record: meta, ...(files ? { files } : {}), ...(onlyIfMissing ? { onlyIfMissing: true } : {}) },
    body || attachmentBlob(record),
    AbortSignal.timeout(120000)
  );
}
// 记录里的原件换成 Blob：文本另有 rawData 时取原字节，兼容旧备份的纯文本 data。
/** @param {Record<string, any>} record */
function attachmentBlob(record) {
  if (record.rawData) return dataUrlBlob(record.rawData);
  return record.kind === "text" ? new Blob([String(record.data ?? "")], { type: record.mime || "text/plain" }) : dataUrlBlob(record.data);
}
// 要整份原件交出去时（收入卷宗）：在存储目录里的照同源地址取，浏览器自己托着字节，不读成 data: URL；只暂存在浏览器里的从表里取。
// 带上 download：取的是落盘的原件，不是换了壳的预览副本（视频只留第一条视频与音轨，见 server/files.js 的 handleRaw 与 video.js）
/** @param {string} id @returns {Promise<Blob|null>} */
async function attachmentBody(id) {
  const scope = bootstrap.store,
    response = await fetch(`/api/files/raw?id=${encodeURIComponent(id)}&download=1`, {
      signal: AbortSignal.timeout(120000)
    }).catch(() => null);
  if (scope !== bootstrap.store) return null;
  if (response?.ok) {
    const blob = await response.blob();
    return scope === bootstrap.store ? blob : null;
  }
  const record = await getAttachment(id);
  return scope === bootstrap.store && record ? attachmentBlob(record) : null;
}
function attachmentStoreMoved(error) {
  return /存储位置已变化/.test(String(error?.message || error));
}
async function getAttachment(id, { scoped = false } = {}) {
  if (!id) return null;
  const scope = bootstrap.store;
  alignAttachmentCache();
  if (attachmentCache.has(id)) return attachmentCache.get(id);
  let record = null,
    failure = null;
  try {
    record = (await storeBridge("/api/files/get", { id }, AbortSignal.timeout(60000))).record || null;
  } catch (error) {
    if (attachmentStoreMoved(error)) {
      if (scoped) throw error;
      return null;
    }
    // 读失败（桥接不在、超时、权限……）不是「没有这一件」：先看本浏览器暂存，再没有就照实交回。
    // 404 是明确的缺件，不算读失败——导入查重把读失败当缺件会去重写同 id 的原件（见 20-backup.js）
    if (error?.status !== 404) failure = error;
  }
  if (scope !== bootstrap.store) return null;
  if (!record) record = await readAttachmentSpill(id, scope?.root || legacyAttachmentOwner());
  if (scope !== bootstrap.store) return null;
  // 读失败不当缺件：不把它记成「没有这一件」，交回给查重的人
  if (!record && failure && scoped) throw failure;
  cacheAttachment(record);
  return record;
}
// 翻阅、预览与最新一问仍取完整正文，不必把非文本原件编成 base64 取回。
async function getAttachmentMeta(id) {
  return (await readAttachmentMeta(id)).record;
}
// 历史只向桥接要摘录；内存与浏览器暂存仍给本地的记录，由历史组装裁摘。
// textLength 和记录分开，摘录不会进完整记录的缓存，也不改写暂存。
async function readAttachmentMeta(id, history = false) {
  if (!id) return { record: null };
  const scope = bootstrap.store;
  alignAttachmentCache();
  if (attachmentCache.has(id)) return { record: attachmentCache.get(id) };
  try {
    const response = await storeBridge(
      "/api/files/get",
      history ? { id, purpose: "history" } : { id, meta: true },
      AbortSignal.timeout(60000)
    );
    if (scope !== bootstrap.store) throw new DOMException("存储位置已变化", "AbortError");
    if (response.record) return response;
  } catch (error) {
    if (attachmentStoreMoved(error)) throw error;
  }
  if (scope !== bootstrap.store) throw new DOMException("存储位置已变化", "AbortError");
  const record = await readAttachmentSpill(id, scope?.root || legacyAttachmentOwner());
  if (scope !== bootstrap.store) throw new DOMException("存储位置已变化", "AbortError");
  return { record };
}
async function deleteAttachment(id) {
  thumbCache.delete(id);
  uncacheAttachment(id);
  if (!id) return;
  const scope = bootstrap.store,
    root = scope?.root || legacyAttachmentOwner(),
    key = attachmentSpillKey(root, id);
  // 磁盘仍有引用、桥接没回执或期间换根，暂存可能仍是唯一的原件，不能当场删去。
  const result = await storeBridge("/api/files/delete", { ids: [id] }, AbortSignal.timeout(20000)).catch(() => null);
  if (!result || result.kept?.includes(id) || bootstrap.store !== scope || attachmentKeepIds().has(id)) return;
  const remove = key =>
    fileStoreRequest("readwrite", db => {
      if (bootstrap.store !== scope || attachmentKeepIds().has(id)) throw new DOMException("附件仍在使用", "AbortError");
      return db.delete(key);
    }).catch(() => {});
  await Promise.all([remove(key), ...(key !== id && root === legacyAttachmentOwner() ? [remove(id)] : [])]);
}
// 消息上的、行迹步骤上的（补言带的附件、工具交回的画面），以及已另存行迹所记的原件。
/** @param {Message[]} messages */
function* messageAttachments(messages, { includeCold = true } = {}) {
  for (const message of messages) {
    yield* message.attachments || [];
    for (const step of allSteps(message)) yield* step.attachments || [];
    if (includeCold) yield* coldFiles(message);
  }
}
function* conversationAttachments(conversations = store.conversations, { includeCold = true } = {}) {
  for (const c of conversations) yield* messageAttachments(everyMessage(c), { includeCold });
}
function* draftAttachments(drafts = store.drafts) {
  for (const draft of Object.values(drafts || {})) yield* draft?.attachments || [];
}
function attachmentIds(messages = []) {
  return Array.from(messageAttachments(messages), file => file?.id).filter(Boolean);
}
// 点发送时拿住的原件：开工前的等待里，用户可能已从草稿里摘掉它，消息还没接手，不能按无人引用删掉。
const attachmentHolds = new Map();
function holdAttachments(files) {
  const scope = bootstrap.store,
    ids = [...new Set((files || []).map(file => file?.id).filter(Boolean))];
  for (const id of ids) attachmentHolds.set(id, (attachmentHolds.get(id) || 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (scope !== bootstrap.store) return;
    for (const id of ids) {
      const count = attachmentHolds.get(id) - 1;
      if (count) attachmentHolds.set(id, count);
      else attachmentHolds.delete(id);
    }
    // 发成了由消息接手；没发成且已从草稿摘掉的，解除保留后照常清掉。
    void deleteAttachments(ids);
  };
}
// 仍在用的附件：各段对话（含换下的版本、旁注，连同行迹里补言带的、工具交回的画面，另存出去的那几答记在 cold.files）、草稿、案上待发的与发送快照
function attachmentKeepIds() {
  const ids = new Set(attachmentHolds.keys());
  const add = file => {
    if (file?.id) ids.add(file.id);
  };
  for (const file of conversationAttachments()) add(file);
  for (const file of draftAttachments()) add(file);
  for (const draft of localDrafts().values()) draft.attachments.forEach(add);
  pendingAttachments.forEach(add);
  return ids;
}
// 对话附件原件合计占用（按 id 去重，同一原件记住两处只算一次）
function usedAttachmentBytes() {
  const seen = new Map();
  const count = file => {
    if (file?.id && !seen.has(file.id)) seen.set(file.id, Number(file.size || 0));
  };
  for (const file of draftAttachments()) count(file);
  for (const file of conversationAttachments()) count(file);
  return [...seen.values()].reduce((a, b) => a + b, 0);
}
// 已收入卷宗的原件由卷宗管理，删除对话或移除待发附件时不会删掉它
async function deleteAttachments(ids) {
  // 调用方通常会在本轮同步代码里紧接着移除消息或草稿；等引用更新完再判断，既不误删共用原件，也不留下孤立数据。
  const scope = bootstrap.store;
  await Promise.resolve();
  if (scope !== bootstrap.store) return;
  const keep = attachmentKeepIds();
  await Promise.all([...new Set(ids)].filter(id => id && !keep.has(id)).map(deleteAttachment));
}
// 按引用清原件要等对话目录已读全、对齐已结束且没有待裁定的补删；补传 IndexedDB 里的原件不必等这些条件。
// 清扫前还会等补删留下的对话暂存清理或合并，并核对仍是同一存储位置（见 settleAttachmentStore）。
function canCleanAttachments() {
  return chatsLoaded && !chatsBroken && !chatsSkipped && !chatsSyncing && !hasPendingChatDeletes();
}
let attachmentsSettling = null;
async function settleAttachmentStore(spillsReady = Promise.resolve(true)) {
  const scope = bootstrap.store,
    work = bootstrap.work,
    files = work?.files || scope?.files || "";
  if (!chatsLoaded || attachmentsSettling === work) return;
  attachmentsSettling = work;
  const sameRoot = () => bootstrap.store === scope && bootstrap.work === work;
  try {
    let keys = [];
    try {
      keys = await fileStoreRequest("readonly", db => db.getAllKeys());
    } catch {}
    if (!sameRoot()) return;
    const root = scope?.root || legacyAttachmentOwner(),
      owned = keys.map(key => ({ key, id: attachmentSpillId(key, root) })).filter(item => item.id);
    if (owned.length) {
      const { has = [] } = await storeBridge(
        "/api/files/has",
        { ids: [...new Set(owned.map(item => item.id))] },
        AbortSignal.timeout(20000)
      );
      const onDisk = new Set(has);
      for (const { key, id } of owned) {
        if (!sameRoot()) return;
        if (!onDisk.has(id)) {
          const record = await fileStoreRequest("readonly", db => db.get(key)).catch(() => null);
          if (!sameRoot()) return;
          if (!record) continue;
          // 推不上去就留在表里，下回再推；推上去了才删表里的
          const pushed = await uploadAttachment({ ...record, id }, null, files).then(
            () => true,
            () => false
          );
          if (!pushed) continue;
          onDisk.add(id);
        }
        if (!sameRoot()) return;
        await fileStoreRequest("readwrite", db => {
          // 打开 IndexedDB 也要等；真正发删除请求前再认一次原来的根。
          if (!sameRoot()) throw new DOMException("存储位置已变化", "AbortError");
          return db.delete(key);
        }).catch(() => {});
      }
    }
    if ((await spillsReady) && sameRoot() && canCleanAttachments())
      await storeBridge("/api/files/clean", { keep: [...attachmentKeepIds()] }, AbortSignal.timeout(60000));
  } catch {
  } finally {
    if (attachmentsSettling === work) attachmentsSettling = null;
  }
}
