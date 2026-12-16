// 言 · 文件 · 接入：选取、拖入、粘贴的文件读成附件；附件原件的下载
// 本文件是 support.js 的一段，由桥接按文件名顺序拼进同一个闭包；无需模块系统
// 附件的上限：单件（置于案上与收入卷宗同一道）；界面上的提示都从这里取数（见 limitLabel），改一处即可。
// 原件直传进存储目录、不经页面的字符串（见 bridgeUpload）；单件仍卡在 256 MB：桥接不在时暂存进浏览器、导出备份，都要整份读成 data: URL，
// 256 MB 编出来三百多 MB，再大就逼近浏览器的字符串上限。
// 能过页面整份进上下文的另有一道 INLINE_FILE_BYTES：超过它的文本不当文本读、没抽出正文的不整份送，交给模型的是本机原件路径（同压缩包）
const MB = 1024 * 1024;
const MAX_FILE_BYTES = 256 * MB;
const INLINE_FILE_BYTES = 32 * MB;
const limitLabel = bytes => (bytes >= 1024 * MB ? `${bytes / (1024 * MB)} GB` : `${Math.round(bytes / MB)} MB`);
const MAX_EXTRACTED_CHARS = 300000;
async function handleFiles(event) {
  await addFiles(event.target.files);
  event.target.value = "";
}
async function addFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  if (view === "library") return addLibraryFiles(files);
  // 一件件读的工夫里人可能已换到别的对话：读好的仍归点选时那一段（见 placeAttachment）
  const key = draftKey();
  let count = pendingAttachments.length,
    added = 0;
  for (const file of files) {
    if (count >= 10) {
      toast(t("一次最多置入 10 件附件"));
      break;
    }
    if (file.size > MAX_FILE_BYTES) {
      toast(t`${file.name} 超过 ${limitLabel(MAX_FILE_BYTES)}，未置入`);
      continue;
    }
    try {
      if (!placeAttachment(key, await ingestFile(file))) break;
      count += 1;
      added += 1;
    } catch {
      toast(t`${file.name} 读取失败`);
    }
  }
  persistDraft();
  renderAttachments();
  // 换了对话，案上的变化才真的不在眼前；只是开了卷宗面板，回对话案上就在，不必说
  if (added && draftKey() !== key) toast(t`已置于原对话的案上：${added} 件`);
}
// 读好的一件放上案：案上（pendingAttachments）此刻若已换成别段的草稿，就记进原来那段的草稿里，回去时还在
function placeAttachment(key, file) {
  // 两批同时读（选取、拖入、卷宗置入）时，开头看到的数量与容量都可能已旧；落进目标草稿的这一刻再核一次。
  const local = draftKey() === key ? null : localDrafts().get(key);
  const attachments = draftKey() === key ? pendingAttachments : (local ?? draftRecord(key)).attachments;
  if (!canPlaceAttachment(file.size, attachments)) {
    void deleteAttachments([file.id]);
    return false;
  }
  if (draftKey() === key) {
    pendingAttachments.push(file);
    // 随即记进草稿：一次拖进好几件，读着后面的时候页面若重画（restoreDraft 照草稿摆案），读好的几件不至于丢
    persistDraft();
    return true;
  }
  if (local) {
    putLocalDraft(key, { ...local, attachments: [...local.attachments, file] });
    return true;
  }
  const draft = draftRecord(key);
  store.drafts ||= {};
  store.drafts[key] = { ...draft, attachments: [...draft.attachments, file], updatedAt: now() };
  saveStoreSoon();
  return true;
}
// 模型输入才换成各家都收的样子：手机原图动辄五六 MB、上万像素，Claude 收图不过 5 MB、长边过八千即拒；
// 认得的格式只有 PNG、JPEG、GIF、WebP。大了的缩到长边 2048、换成 JPEG（带透明的 PNG 仍存 PNG），别的格式能解开的一并转。
// 解不开的（Edge 不认 HEIC）不当图，作文件留着，抽取那栏说明原因
const IMAGE_SENDABLE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]),
  IMAGE_MAX_BYTES = 3.5 * MB,
  IMAGE_MAX_SIDE = 2048;
/** @param {File} file @returns {Promise<File|null>} 原样可用给原件，换过的给模型用的派生件，解不开给 null */
async function sendableImage(file) {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return IMAGE_SENDABLE.has(file.type) ? file : null;
  const long = Math.max(bitmap.width, bitmap.height);
  if (IMAGE_SENDABLE.has(file.type) && file.size <= IMAGE_MAX_BYTES && long <= IMAGE_MAX_SIDE) {
    bitmap.close();
    return file;
  }
  // GIF 缩了就不动了，不大的照原样留着
  if (file.type === "image/gif" && file.size <= IMAGE_MAX_BYTES) {
    bitmap.close();
    return file;
  }
  const scale = Math.min(1, IMAGE_MAX_SIDE / long),
    canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const type = file.type === "image/png" ? "image/png" : "image/jpeg";
  let blob = await canvas.convertToBlob({ type, quality: 0.88 });
  if (blob.size > IMAGE_MAX_BYTES) blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.82 });
  const name =
    blob.type === file.type
      ? file.name
      : `${String(file.name || t("图片")).replace(/\.[^.]+$/, "")}.${blob.type === "image/png" ? "png" : "jpg"}`;
  return new File([blob], name, { type: blob.type, lastModified: file.lastModified });
}
async function ingestFile(original) {
  const file = original;
  let unreadable = "",
    modelImage = false,
    image = false;
  if (original.type.startsWith("image/") || /\.(heic|heif|avif|bmp|tiff?)$/i.test(original.name)) {
    const sendable = await sendableImage(original).catch(() => null);
    if (sendable) {
      image = true;
      modelImage = sendable !== original;
    } else unreadable = t("浏览器解不开这种图片（HEIC 之类），没法转成模型收的格式；可先另存成 JPG 再置入");
  }
  /** @type {Attachment["kind"]} */
  let kind = "file";
  if (image) kind = "image";
  else if (file.size <= INLINE_FILE_BYTES && (isTextFile(file) || (fileKind(file.name) === OTHER_FILE && (await sniffText(file))))) {
    kind = "text";
  }
  const id = uid();
  // 文本解成正文供模型读；落盘仍给原字节，GBK、UTF-16 与 BOM 都不改。
  const text = kind === "text" ? await readFile(file, "text") : "";
  const metadata = {
    id,
    kind,
    name: file.name || t("未命名文件"),
    mime: file.type || "application/octet-stream",
    size: file.size,
    modifiedAt: file.lastModified || Date.now(),
    ...(modelImage ? { modelImage } : {})
  };
  let extractedText = "",
    extractionError = unreadable;
  if (kind === "file" && !unreadable)
    try {
      extractedText = await extractDocumentText(metadata.name, file);
    } catch (error) {
      extractionError = String(error.message || error).slice(0, 200);
    }
  if (kind === "text") await putAttachment({ ...metadata, data: text, extractedText, extractionError }, file);
  else await putAttachment({ ...metadata, extractedText, extractionError }, file);
  // 顺手记下文字量的估算：上下文计数与「是否整份塞进提示」都按它算，不再拿文件字节数粗估（压缩过的 docx 字节数与字数没什么关系）。
  // extractionError 也带上：发给模型时照实说「本机没抽出正文」的缘由（扫描件、解不开的图、库没载入），不然它只收到一份读不懂的原件
  const words = kind === "text" ? text : extractedText;
  return {
    ...metadata,
    extracted: !!extractedText,
    ...(extractionError ? { extractionError } : {}),
    ...(words ? { tokens: estimateText(words) } : {})
  };
}

// 图的原件始终留在附件目录；只在交给模型时取原件并复用图片适配。直取 Blob，不把大图先编成 data: URL。
/** @param {Attachment} metadata */
async function modelImageData(metadata) {
  const body = await attachmentBody(metadata.id);
  if (!body) return "";
  const file = await sendableImage(new File([body], metadata.name, { type: metadata.mime || body.type })).catch(() => null);
  return file ? String(await readFile(file, "data")) : "";
}

async function downloadAttachment(id) {
  // 原件在存储目录里：照同源地址直接下（桥接按原名回附件头），不把整份读进页面编成 data: URL。
  // 只暂存在浏览器里的（落盘时桥接断着，还没推进目录）才从表里取
  const scope = bootstrap.store,
    onDisk = await storeBridge("/api/files/has", { ids: [id] }, AbortSignal.timeout(8000))
      .then(data => data.has?.includes(id))
      .catch(() => false);
  if (scope !== bootstrap.store) return;
  if (onDisk) {
    downloadHref(`/api/files/raw?id=${encodeURIComponent(id)}&download=1`, "");
    return;
  }
  try {
    const file = await getAttachment(id);
    if (scope !== bootstrap.store) return;
    if (!file) return toast(t("附件原件已找不到"));
    downloadHref(URL.createObjectURL(attachmentBlob(file)), file.name || t("附件"), true);
  } catch {
    toast(t("附件读取失败"));
  }
}
