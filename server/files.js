// 言 · 桥接的附件目录：附件原件与对话、卷宗、配置放在同一个存储根里（附件/），不再只存在某一个浏览器的 IndexedDB 里
// 由 server.js 装配：require("./server/files.js")({ filesHome })
// 一件附件两份文件：原件（通常为「<id>.<扩展名>」）（文本就是文本，图片就是图片，双击能开）与「<id>.json」（名字、类型、大小、抽出的正文）。
// 页面按 id 存取，交出去的还是它原先在 IndexedDB 里的样子：{ id, kind, name, mime, size, data, extractedText… }，data 是文本或 data: URL
"use strict";
const {
  sendJson,
  jsonRoute,
  errorText,
  uniqueStamp,
  writeAtomic,
  replaceFile,
  receiveUpload,
  sendFile,
  openWithSystem,
  readJsonFile
} = require("./http.js");
const fs = require("node:fs");
const path = require("node:path");
const { decodeText } = require("./work/text.js");

module.exports = function createFiles({ filesHome, playable, route = jsonRoute, referenced = () => new Set() }) {
  const ID = /^[A-Za-z0-9_-]{1,80}$/,
    EXTENSION = /^\.[A-Za-z0-9]{1,10}$/,
    // 页面那头单件上限 256 MB（见 src/13-files/00-ingest.js），与收入卷宗同
    PUT_LIMIT = 256 * 1024 * 1024,
    // 清理只动放了一天以上的：别的标签页刚置入、草稿还没来得及写进配置的那件，不能因为「没人引用」被当场删掉
    CLEAN_GRACE_MS = 24 * 60 * 60 * 1000;
  function checkId(value) {
    const id = String(value || "");
    if (!ID.test(id)) throw Error("附件 id 无效");
    return id;
  }
  function home() {
    const dir = filesHome();
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  // 原件的扩展名取自原名，只留字母数字，免得怪名字在目录里生事
  function extensionOf(name) {
    const ext = path.extname(String(name || ""));
    return EXTENSION.test(ext) ? ext.toLowerCase() : "";
  }
  // 只认已落定的原件名：上传和元数据写入的临时名还带有额外戳记；真正名为「<id>.tmp」的原件照认。
  function rawFileOf(dir, id, meta, listNames = () => fs.readdirSync(dir)) {
    const isRaw = (name, pointed = false) => {
      if (typeof name !== "string" || !name.startsWith(id)) return false;
      const suffix = name.slice(id.length).toLowerCase();
      // 换版原件只凭已提交元数据认，不从目录兜底猜中未提交的一版。
      const generation = /^\.v-\d+-[a-z0-9]+(?:\.[a-z0-9]{1,10})?$/.test(suffix);
      if (!(pointed && generation) && suffix && suffix !== ".raw.json" && (suffix === ".json" || !EXTENSION.test(suffix))) return false;
      return fs.statSync(path.join(dir, name), { throwIfNoEntry: false })?.isFile();
    };
    // 元数据指向的不是普通文件时，也继续按 id 寻找可用的旧原件。
    return isRaw(meta?.file, true) ? meta.file : listNames().find(name => isRaw(name)) || "";
  }
  function readMeta(dir, id) {
    const meta = readJsonFile(path.join(dir, `${id}.json`));
    return meta && typeof meta === "object" && !Array.isArray(meta) ? meta : null;
  }
  // 存在不等于可取：占用或权限可能挡住打开。只短暂打开检查，不读原件，也不把预览换壳算成原件。
  function downloadableRaw(dir, id, meta, listNames) {
    if (!meta) return "";
    try {
      const raw = rawFileOf(dir, id, meta, listNames);
      if (raw) fs.closeSync(fs.openSync(path.join(dir, raw), "r"));
      return raw;
    } catch {
      return "";
    }
  }
  // 原件直传（见 http.js 的 receiveUpload）：说明是 { record }——附件的元数据与抽出的正文，不带 data；其后是原件的字节（文本附件读回时识别编码）
  async function handlePut(req, res) {
    try {
      const dir = home();
      /** @type {Record<string, any>} */
      let record = {},
        id = "",
        kind = "file",
        file = "",
        onlyIfMissing = false;
      const { file: temp, bytes } = await receiveUpload(req, PUT_LIMIT, head => {
        if (head?.files && (path.relative(dir, String(head.files)) || path.relative(dir, filesHome())))
          throw Error("存储位置已变化，请刷新页面后重试");
        record = head?.record;
        if (!record || typeof record !== "object") throw Error("缺少附件内容");
        onlyIfMissing = head?.onlyIfMissing === true;
        id = checkId(record.id);
        kind = ["image", "text", "file"].includes(record.kind) ? record.kind : "file";
        // 原件本身是 .json 的，与元数据同名会被元数据盖掉：另取「<id>.raw.json」（id 里没有点，不与别件相混）
        const extension = extensionOf(record.name);
        file = `${id}${extension === ".json" ? ".raw" : ""}${extension}`;
        return path.join(dir, `${file}.${uniqueStamp()}.tmp`);
      });
      if (path.relative(dir, filesHome())) {
        fs.rmSync(temp, { force: true });
        throw Error("存储位置已变化，请刷新页面后重试");
      }
      // 原件先就位、元数据最后提交。已有原件时用新名字，不先覆盖仍被旧元数据引用的字节。
      const previous = rawFileOf(dir, id, readMeta(dir, id)),
        { data: _data, rawData: _rawData, ...rest } = record;
      // 导入只补缺：查重时读不出来、这边其实有的，原样留着——同一 id 的两份内容不同的话，换掉就是丢原件。
      // 原件在、元数据却缺了（上一回没提交完）：把元数据补上指向已在那儿的原件，字节一字不动——
      // 不补的话这一件在存储根里再查不到
      if (onlyIfMissing && previous) {
        fs.rmSync(temp, { force: true });
        if (!readMeta(dir, id)) {
          const size = fs.statSync(path.join(dir, previous), { throwIfNoEntry: false })?.size;
          writeAtomic(
            path.join(dir, id + ".json"),
            JSON.stringify({ 言: "附件", ...rest, id, kind, file: previous, ...(Number.isFinite(size) ? { bytes: size } : {}) }, null, 1)
          );
        }
        sendJson(res, 200, { id, bytes, skipped: true });
        return;
      }
      if (previous === file) file = id + ".v-" + uniqueStamp().replace(".", "-") + extensionOf(record.name);
      const target = path.join(dir, file);
      let installed = false;
      try {
        replaceFile(temp, target);
        installed = true;
        writeAtomic(path.join(dir, id + ".json"), JSON.stringify({ 言: "附件", ...rest, id, kind, file, bytes }, null, 1));
      } catch (error) {
        try {
          fs.rmSync(installed ? target : temp, { force: true });
        } catch {}
        throw error;
      }
      // 提交已成功：旧原件占用时留给稍后的清理，不把成功提交报成失败。
      if (previous && previous !== file) {
        try {
          fs.rmSync(path.join(dir, previous), { force: true });
        } catch {}
      }
      sendJson(res, 200, { id, bytes });
    } catch (error) {
      if (!res.headersSent) sendJson(res, 400, { error: `附件未能落盘：${errorText(error, 200)}` });
    }
  }
  // 摘录只带历史用得到的字段。字数和截点沿页面旧口径（JS 字符串的 length / slice）。
  const HISTORY_TEXT_CHARS = 3000; // 与 src/14-chat-engine/00-history.js 的本地裁摘一致
  function historyExcerpt({ id, kind, name, size }, field, text) {
    const value = String(text || "");
    return {
      record: { id, kind, name, size, ...(kind === "text" || value ? { [field]: value.slice(0, HISTORY_TEXT_CHARS) } : {}) },
      textLength: value.length
    };
  }
  // meta：取全文，不取非文本原件；purpose: "history" 只取开头和字数，不动解码与缺件口径。
  const handleGet = route(
    async (body, req, res) => {
      const id = checkId(body.id),
        dir = home(),
        meta = readMeta(dir, id);
      if (!meta) return sendJson(res, 404, { error: "附件不在存储目录里" });
      const history = body.purpose === "history";
      if (history && meta.kind !== "text") return historyExcerpt(meta, "extractedText", meta.kind !== "image" && meta.extractedText);
      const { 言: _mark, file: _file, bytes: _bytes, ...record } = meta;
      if (body.meta && meta.kind !== "text") return { record };
      const raw = rawFileOf(dir, id, meta);
      if (!raw) return sendJson(res, 404, { error: "附件原件不在存储目录里" });
      const bytes = fs.readFileSync(path.join(dir, raw));
      if (meta.kind === "text") {
        record.data = decodeText(bytes)?.text ?? bytes.toString("utf8");
        if (history) return historyExcerpt(record, "data", record.data);
        // 翻阅只需要正文；整份读取（含备份）才附上不能由 UTF-8 正文还原的原字节。
        if (!body.meta && !Buffer.from(record.data, "utf8").equals(bytes))
          record.rawData = `data:${meta.mime || "application/octet-stream"};base64,${bytes.toString("base64")}`;
      } else record.data = `data:${meta.mime || "application/octet-stream"};base64,${bytes.toString("base64")}`;
      return { record };
    },
    error => errorText(error, 200)
  );
  /** @param {string} id */
  function rawPathOf(id) {
    const dir = home(),
      raw = rawFileOf(dir, id, readMeta(dir, id));
    if (!raw) throw Error("附件原件不在存储目录里");
    return path.join(dir, raw);
  }
  // 原件交给本机工具时只取位置（如压缩包），不用先把整份编成 base64。
  const handlePath = route(
    async body => {
      const id = checkId(body.id);
      return { id, path: path.resolve(rawPathOf(id)) };
    },
    error => errorText(error, 200)
  );
  // 一批原件在哪：发问时随附件说明交给模型，它才知道用户随问发来的文件不在工作目录里、原件在哪。
  // 只回真要得到路径的（不在存储目录里的不回），一次问齐，免得每件附件一个来回
  const handlePaths = route(
    async body => {
      const dir = home(),
        ids = (Array.isArray(body.ids) ? body.ids : []).map(String).filter(id => ID.test(id));
      const paths = {};
      for (const id of ids) {
        const raw = rawFileOf(dir, id, readMeta(dir, id));
        if (raw) paths[id] = path.resolve(path.join(dir, raw));
      }
      return { paths };
    },
    error => errorText(error, 200)
  );
  // 原件直取：GET /api/files/raw?id=…。预览器看 PDF、放音视频用它——同源地址，不必把整份原件编成 data: URL 经 JSON 取回，也免得 blob: 地址被页面的 CSP 挡住
  async function handleRaw(req, res) {
    try {
      const query = new URL(req.url, "http://127.0.0.1").searchParams,
        id = checkId(query.get("id")),
        dir = home(),
        meta = readMeta(dir, id),
        raw = downloadableRaw(dir, id, meta);
      if (!raw) return sendJson(res, 404, { error: "附件原件不在存储目录里" });
      const file = path.join(dir, raw),
        name = meta.name || raw,
        download = !!query.get("download");
      await sendFile(req, res, download ? file : await playable(req, file, name), { name, download });
    } catch (error) {
      if (!res.headersSent) sendJson(res, 404, { error: errorText(error, 200) });
    }
  }
  // 以本机程序打开附件原件（原件落盘时带着原扩展名，系统认得该用什么开）
  const handleOpen = route(
    async body => {
      const id = checkId(body.id);
      openWithSystem(rawPathOf(id));
      return { opened: id };
    },
    error => errorText(error, 200)
  );
  // 补传与下载共用原件的判据；批量查找时需要兜底才列目录，且只列一次。
  const handleHas = route(
    async body => {
      const dir = home(),
        ids = (Array.isArray(body.ids) ? body.ids : []).map(String).filter(id => ID.test(id));
      let names;
      const listNames = () => (names ??= fs.readdirSync(dir));
      return { has: ids.filter(id => downloadableRaw(dir, id, readMeta(dir, id), listNames)) };
    },
    error => errorText(error, 200)
  );
  const handleDelete = route(
    async body => {
      const dir = home(),
        keep = referenced(),
        kept = [];
      let removed = 0;
      for (const value of Array.isArray(body.ids) ? body.ids : [body.id]) {
        if (!ID.test(String(value || ""))) continue;
        const id = String(value);
        if (keep.has(id)) {
          kept.push(id);
          continue;
        }
        const raw = rawFileOf(dir, id, readMeta(dir, id));
        if (raw) fs.rmSync(path.join(dir, raw), { force: true });
        if (fs.existsSync(path.join(dir, `${id}.json`))) {
          fs.rmSync(path.join(dir, `${id}.json`), { force: true });
          removed += 1;
        }
      }
      return { removed, ...(kept.length ? { kept } : {}) };
    },
    error => `附件未能删除：${errorText(error, 200)}`
  );
  // 页面清单保护本地待发保留项；桥接再合并磁盘上的引用，不能由一个旧页面决定其他页面的附件存亡。
  // 不在 keep 的条目按各自的修改时间清理；旧 .tmp 单独处理，不计入 removed / bytes。显式删除不等一天。
  const handleClean = route(
    async body => {
      if (!Array.isArray(body.keep)) throw Error("缺少仍在用的附件清单");
      const keep = new Set([...body.keep.map(String), ...referenced()]),
        dir = home(),
        cutoff = Date.now() - CLEAN_GRACE_MS;
      let removed = 0,
        bytes = 0;
      for (const name of fs.readdirSync(dir)) {
        const id = name.split(".")[0],
          validId = ID.test(id),
          generation = /^\.v-\d+-[a-z0-9]+(?:\.[a-z0-9]{1,10})?$/i.test(name.slice(id.length)),
          temp = name.endsWith(".tmp") && !generation && (!validId || name !== `${id}.tmp`);
        if (!temp && !validId) continue;
        if (!temp && keep.has(id)) {
          // 旧版原件仍可能被本机程序打开。只有新式换版孤件、且确定不是当前提交的那份时才清。
          if (!generation) continue;
          const meta = readMeta(dir, id);
          if (!meta || rawFileOf(dir, id, meta) === name) continue;
        }
        const file = path.join(dir, name),
          stat = fs.statSync(file, { throwIfNoEntry: false });
        if (!stat?.isFile() || stat.mtimeMs >= cutoff) continue;
        fs.rmSync(file, { force: true });
        if (temp) continue;
        if (name === `${id}.json`) removed += 1;
        else bytes += stat.size;
      }
      return { removed, bytes };
    },
    error => `附件未能清理：${errorText(error, 200)}`
  );
  return {
    routes: {
      "POST /api/files/put": handlePut,
      "POST /api/files/get": handleGet,
      "POST /api/files/path": handlePath,
      "POST /api/files/paths": handlePaths,
      "GET /api/files/raw": handleRaw,
      "POST /api/files/has": handleHas,
      "POST /api/files/open": handleOpen,
      "POST /api/files/delete": handleDelete,
      "POST /api/files/clean": handleClean
    }
  };
};
