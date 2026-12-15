// 言 · 桥接 · 执事的文件接口：写（覆盖时照原文件的编码与换行）、读、精确替换、下载进目录
// 由 server/work/index.js 装配，落点、沙箱、锁与报错的写法都从那里传进来（work）
"use strict";
const fs = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");
const { jsonRoute, requestSignal } = require("../http.js");
const { fetchPublicResponse, readLimitedBytes } = require("../web.js");
const { describeFsError, clampNumber, canonicalPath, pathIsInside } = require("./paths.js");
const { decodeText, encodeText, countLines, splitLines, changeHunks, nearestPassage } = require("./text.js");
const writeTextAtomic = require("./atomic.js");
const { readOffice, patchOffice } = require("./office.js");
// 读一回最多交出多少字
const WORK_FILE_LIMIT = 200000;
// 编辑器只取可无损写回的完整原文，不把模型读到的带行号截断内容当原件。
// 上限按编辑框里的字数（CRLF 归一成 LF）算：写回时又把 LF 换成 CRLF，按含 CR 的字数卡会让刚存好的文件再开时报超限。
function editorText(buffer, decoded) {
  if (!decoded || !encodeText(decoded.text, decoded.encoding)?.equals(buffer)) throw Error("此文件不能无损编辑");
  const text = decoded.text;
  if (text.replace(/\r\n/g, "\n").length > WORK_FILE_LIMIT) throw Error("文件超过编辑上限（20 万字）");
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text) || /\r(?!\n)/.test(text) || (text.includes("\r\n") && /(^|[^\r])\n/.test(text)))
    throw Error("此文件含特殊控制字符或混合换行，不能无损编辑");
  return text.replace(/\r\n/g, "\n");
}
// 文件指纹：读、写、改都捎回一枚，页面记在那一步上；再写、再改时带上自己最后见到的那枚（seen），在锁里与现状比——
// 对不上就是读过之后被别人（别的帮手、主模型、编辑器、指令）改过。按内容算，改了又改回去的不算
const fingerprint = buffer => crypto.createHash("sha1").update(buffer).digest("hex").slice(0, 16);

module.exports = function createFiles(work) {
  const { failed, resolveWorkdir, targetOf, missingHint, shownPath, strictBox, lockFile } = work;
  // 锁按实际目标认。排队期间链接或父目录改了，旧的门禁与锁不再代表当前目标。
  async function lockTarget(workdir, body, file, signal) {
    const original = await canonicalPath(file);
    const release = await lockFile(original, signal);
    const verify = async () => {
      signal.throwIfAborted();
      const checked = await targetOf(workdir, { ...body, path: file }, { write: true });
      if (checked !== file || (await canonicalPath(file)) !== original) throw Error("写入目标在等待期间已改变");
      signal.throwIfAborted();
    };
    try {
      await verify();
      return { release, verify };
    } catch (error) {
      release();
      throw error;
    }
  }
  const writeHandler = async (body, req, res) => {
    // 页面停了就别再动文件：排队等锁时停下，锁到手也不写（见 locks.js）
    const signal = requestSignal(res);
    const workdir = resolveWorkdir(body.workdir),
      file = await targetOf(workdir, body, { write: true });
    if (file === workdir) throw Error("请给出文件名");
    const content = String(body.content ?? "");
    if (body.editor === "office" && (typeof body.seen !== "string" || !body.seen)) throw Error("编辑保存须带原文件指纹");
    if (
      body.editor === true &&
      (typeof body.content !== "string" || typeof body.seen !== "string" || !body.seen || content.length > WORK_FILE_LIMIT)
    )
      throw Error("编辑保存须带原文件指纹及完整正文（不超过 20 万字）");
    if (Buffer.byteLength(content) > 32 * 1024 * 1024) throw Error("单个文件不超过 32 MB");
    const { release, verify } = await lockTarget(workdir, body, file, signal);
    try {
      const existing = await fs.promises.stat(file).catch(error => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (!existing && (body.editor === true || body.editor === "office"))
        return { stale: true, path: shownPath(workdir, file), sig: "", missing: true };
      if (body.create === true && existing) throw Error(`${path.basename(file)} 已存在`);
      if (existing?.isDirectory()) throw Error(`${body.path} 是目录，不能作为文件写入`);
      if (existing && !existing.isFile()) throw Error("只支持普通文件");
      if (existing && existing.size > 32 * 1024 * 1024) throw Error("原文件超过 32 MB，不予覆盖");
      // 这一答（或这名帮手）没读过它就整份覆盖：先拦下，请它读了再写——最危险的整份覆盖不该比 edit_file 更不设防。
      // 空文件不拦。判据用 stat 的字节数：几百 MB 的旧件为这一句整份读进来太贵，而 read_file 只读到 8 MB，
      // 这么大的文件本来就算「没读过」
      if (body.unseen === true && existing?.size)
        throw Error(`${body.path} 已存在（${existing.size} 字节），整份覆盖前请先 read_file 看过全文`);
      await verify();
      await fs.promises.mkdir(path.dirname(file), { recursive: true }).catch(error => {
        throw Error(describeFsError(error, path.dirname(String(body.path))));
      });
      const existed = !!existing,
        // 文件已经存在却读不出，绝不可把「未知」当成空文件覆盖。
        previous = existed ? await fs.promises.readFile(file) : null;
      // 读过之后被别人改过：拿旧印象整份写回，别人的改动就悄悄没了。不写，回现状的指纹，页面据此查是谁改的、请它重读
      // 读后被清空也算被改过（空的也有指纹）：不比长度
      if (typeof body.seen === "string" && (!previous || fingerprint(previous) !== body.seen))
        return { stale: true, path: shownPath(workdir, file), sig: previous ? fingerprint(previous) : "", missing: !previous };
      // 读时带着基准（人的保存总要带）：替换前再核一次，临时件已备好、原件尚未换，这一小段里别处写入就作废。
      // 只比读时的那一枚指纹，不比长度——空的也有指纹。
      const expected = typeof body.seen === "string" && body.seen ? body.seen : "";
      const commit = async buffer => {
        try {
          await verify();
          await writeTextAtomic(
            file,
            buffer,
            signal,
            expected
              ? async () => {
                  const now = await fs.promises.readFile(file).catch(error => {
                    if (error.code === "ENOENT") return null;
                    throw error;
                  });
                  return !!now && fingerprint(now) === expected;
                }
              : null
          );
          return null;
        } catch (error) {
          if (error.code !== "YAN_STALE") throw Error(describeFsError(error, String(body.path)));
          const now = await fs.promises.readFile(file).catch(() => null);
          return { stale: true, path: shownPath(workdir, file), sig: now ? fingerprint(now) : "", missing: !now };
        }
      };
      if (body.editor === "office") {
        const output = patchOffice(file, previous, body.parts);
        if (output !== previous) {
          const stale = await commit(output);
          if (stale) return stale;
        }
        return { sig: fingerprint(output) };
      }
      const prior = previous ? decodeText(previous) : null,
        previousText = prior?.text ?? "",
        previousLines = previousText ? countLines(previousText) : 0;
      if (body.editor === true) editorText(previous, prior);
      // 覆盖时照原文件的样子写：带 BOM 的还带、UTF-16 的还是 UTF-16，原文多半是 CRLF 而写来的只有 LF 的换成 CRLF。
      // GBK 编不回去，存成 UTF-8
      const crlf = (previousText.match(/\r\n/g) || []).length,
        lf = (previousText.match(/\n/g) || []).length,
        text = crlf && crlf * 2 >= lf && !content.includes("\r\n") ? content.replace(/\n/g, "\r\n") : content,
        output = (prior && encodeText(text, prior.encoding)) || Buffer.from(text, "utf8");
      if (output.length > 32 * 1024 * 1024) throw Error("单个文件不超过 32 MB");
      // 写出前先看它能不能由同一个编辑入口读回：上限、混合换行、无损编码都照读时的口径，别存成下一回打不开的样子。
      if (body.editor === true) editorText(output, decodeText(output));
      const stale = await commit(output);
      if (stale) return stale;
      // 页面里人的保存（editor: true）：回包只带指纹就够了。几千行的文件不必为它算一份行级增删与旧侧原文
      // （页面只读 stale 与 sig；4000 行的样本回包约 164 KB）。模型工具的写入不带 editor，照旧回真正的增删行。
      if (body.editor === true) return { sig: fingerprint(output) };
      // 覆盖时按行比出真增删，并把改动那一带的旧侧行捎回页面，删去的那些才有红可看。
      // 新的一侧整份就在这一步的参数里，不必另存；也不按「开头 N 字」截——改在文件后头时两截开头一模一样，
      // 并排一比成了「什么都没改」（见 text.js 的 changeHunks）
      const same = existed && previousText === content,
        diff = existed && !same ? changeHunks(previousText, content) : null,
        lines = countLines(content),
        counts = diff ? { added: diff.added, removed: diff.removed } : { added: existed ? 0 : lines, removed: 0 };
      return {
        path: shownPath(workdir, file),
        bytes: output.length,
        lines,
        existed,
        ...(previous?.length && !prior ? { binary: true } : {}),
        ...(prior?.encoding === "gbk" ? { converted: "gbk" } : {}),
        previousLines,
        ...counts,
        sig: fingerprint(output),
        ...(diff?.hunks.length ? { diff: { hunks: diff.hunks, old: diff.old } } : {})
      };
    } finally {
      release();
    }
  };
  // 写入的正文本身限 32 MB，整份 JSON 还要多一层转义，请求体放宽到 64 MB；其余接口沿用默认的 16 MB。
  const handleWorkWrite = jsonRoute(writeHandler, failed, 64 * 1024 * 1024);
  const handleWorkRead = jsonRoute(async body => {
    const workdir = resolveWorkdir(body.workdir),
      file = await targetOf(workdir, body);
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat) throw Error(`文件不存在：${body.path}${await missingHint(workdir, file, strictBox(body))}`);
    if (stat.isDirectory()) throw Error(`${body.path} 是目录，请改用 list_files`);
    if (!stat.isFile()) throw Error("只支持普通文件");
    if (stat.size > 8 * 1024 * 1024) throw Error("文件超过 8 MB，不予读取");
    const buffer = await fs.promises.readFile(file).catch(error => {
      throw Error(describeFsError(error, String(body.path)));
    });
    if (body.editor === "office") return { parts: readOffice(file, buffer), sig: fingerprint(buffer) };
    const decoded = decodeText(buffer);
    if (!decoded) throw Error("二进制文件，不予读取");
    if (body.editor === true) return { text: editorText(buffer, decoded), encoding: decoded.encoding, sig: fingerprint(buffer) };
    const lines = splitLines(decoded.text),
      offset = Math.floor(clampNumber(body.offset, 1, 1, Math.max(1, lines.length))),
      limit = Math.floor(clampNumber(body.limit, 400, 1, 2000));
    const slice = lines.slice(offset - 1, offset - 1 + limit);
    let text = slice.map((line, i) => `${String(offset + i).padStart(4)}| ${line}`).join("\n");
    // limit 最小就是 1 行；单行本身就超上限时，再读一次也还是同一行、同一处截断，教模型改走指令
    const truncated = text.length > WORK_FILE_LIMIT;
    if (truncated)
      text = `${text.slice(0, WORK_FILE_LIMIT)}\n…（内容过长已截断；单行超过 ${WORK_FILE_LIMIT} 字时 read_file 取不到余下的，可改用 run_command 分段取）`;
    return {
      path: shownPath(workdir, file),
      totalLines: lines.length,
      offset,
      shown: slice.length,
      truncated,
      text,
      encoding: decoded.encoding,
      sig: fingerprint(buffer)
    };
  }, failed);
  // ---- edit_file：精确文本替换。old 必须在文件里唯一出现（或显式 replace_all）；文件是 CRLF 时把片段的换行也换成 CRLF 再匹配
  const editHandler = async (body, req, res) => {
    // 页面停了就别再动文件：排队等锁时停下，锁到手也不写（见 locks.js）
    const signal = requestSignal(res);
    const workdir = resolveWorkdir(body.workdir),
      file = await targetOf(workdir, body, { write: true });
    const oldText = String(body.old ?? ""),
      newText = String(body.new ?? ""),
      replaceAll = body.replaceAll === true;
    if (file === workdir) throw Error("请给出文件名");
    if (!oldText) throw Error("old 不能为空；新建文件请用 write_file");
    if (oldText === newText) throw Error("old 与 new 相同，无需修改");
    const { release, verify } = await lockTarget(workdir, body, file, signal);
    try {
      const stat = await fs.promises.stat(file).catch(() => null);
      if (!stat) throw Error(`文件不存在：${body.path}${await missingHint(workdir, file, strictBox(body))}`);
      if (stat.isDirectory()) throw Error(`${body.path} 是目录`);
      if (!stat.isFile()) throw Error("只支持普通文件");
      if (stat.size > 8 * 1024 * 1024) throw Error("文件超过 8 MB，不予编辑");
      const raw = await fs.promises.readFile(file),
        decoded = decodeText(raw);
      if (!decoded) throw Error("二进制文件，不予编辑");
      if (decoded.encoding === "gbk")
        throw Error("文件是 GBK 编码，edit_file 只改 UTF-8 / UTF-16 的文件；请用 write_file 整体重写（会存成 UTF-8），或用指令转码后再改");
      // 大半是 UTF-8、夹着几行 GBK 的（中文 Windows 上的老脚本、老源码）读时也认作 UTF-8；整份写回会把没改的那几行毁掉
      if (!encodeText(decoded.text, decoded.encoding).equals(raw))
        throw Error("文件里夹着不是 UTF-8 的字节（多半是几行 GBK），整份写回会把它们毁掉；请用指令转码后再改，或用 write_file 整体重写");
      // 文件里有 CRLF、片段只有 LF：先照原样找（混着两种换行的文件，要改的那段可能本就是 LF），找不到再按 CRLF 找
      const source = decoded.text,
        crlf = source.includes("\r\n") && !oldText.includes("\r\n") && (!oldText.includes("\n") || !source.includes(oldText));
      const needle = crlf ? oldText.replace(/\r?\n/g, "\r\n") : oldText,
        replacement = crlf ? newText.replace(/\r?\n/g, "\r\n") : newText;
      let count = 0;
      for (let at = source.indexOf(needle); at >= 0; at = source.indexOf(needle, at + needle.length)) count += 1;
      if (!count) {
        // 多半是手里的原文旧了（指令或别处改过这个文件）：把文件里最像的位置附近几行附上，不必先从头读文件
        const near = nearestPassage(source, oldText);
        throw Error(
          near
            ? `未找到要替换的文本：old 须与文件内容逐字一致。文件里最像的一段在下方。只替换此处时，请去掉行号，从现有内容复制一段唯一的 old 再试；要改更长的一段，用 read_file 从这些行附近核对：\n${near}`
            : "未找到要替换的文本：old 必须与文件内容逐字一致（含缩进与空格），请先 read_file 核对"
        );
      }
      if (count > 1 && !replaceAll) throw Error(`要替换的文本出现了 ${count} 处，请提供更长的唯一片段，或设置 replace_all`);
      // 在构造结果前限制膨胀；按 UTF-16 code unit 先挡住明显过大的输出，
      // 再按实际编码字节数校验（不会先分配无限大的字符串）。
      const occurrences = replaceAll ? count : 1,
        units = source.length + occurrences * (replacement.length - needle.length),
        maxBytes = 32 * 1024 * 1024;
      if (units > maxBytes || (decoded.encoding.startsWith("utf-16") && units * 2 > maxBytes)) throw Error("单个文件不超过 32 MB");
      const result = replaceAll ? source.split(needle).join(replacement) : source.replace(needle, () => replacement);
      // 按原来的编码写回：UTF-16 的还是 UTF-16，带 BOM 的还带 BOM
      const output = encodeText(result, decoded.encoding);
      if (output.length > maxBytes) throw Error("单个文件不超过 32 MB");
      await verify();
      const before = fingerprint(raw);
      await writeTextAtomic(file, output, signal, async () => {
        await verify();
        const current = await fs.promises.readFile(file).catch(error => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        return !!current && fingerprint(current) === before;
      }).catch(error => {
        throw Error(describeFsError(error, String(body.path)));
      });
      const line = source.slice(0, source.indexOf(needle)).split(/\r?\n/).length;
      // 读过之后被别人改过、要改的这段原文却还对得上：照改（原文比对已兜住这一处），捎回改前的指纹，页面据此说是谁动过、别处的现状它没看过
      return {
        path: shownPath(workdir, file),
        replaced: replaceAll ? count : 1,
        line,
        lines: countLines(result),
        bytes: output.length,
        sig: fingerprint(output),
        ...(typeof body.seen === "string" && before !== body.seen ? { drift: before } : {})
      };
    } finally {
      release();
    }
  };
  // 改出来的正文可以长到 32 MB，new 可能就有这么大，请求体同样放宽到 64 MB。
  const handleWorkEdit = jsonRoute(editHandler, failed, 64 * 1024 * 1024);
  // ---- download_file：把网上的文件存到文件工具允许的落点，缺省是工作目录。地址门禁与 http_request 同一套（本机回环放行，
  // 内网按页面给的档位：问而后行不碰，审而后行审准了带 allowPrivate；见 server/web.js 的 assertPublicUrl）；path 给目录或省略时按网址里的文件名存，
  // 已有同名文件就加 (2)；最多 64 MB
  const DOWNLOAD_LIMIT = 64 * 1024 * 1024;
  function downloadUrl(raw) {
    try {
      return new URL(String(raw || "").trim());
    } catch {
      throw Error("网址无效");
    }
  }
  async function downloadTarget(workdir, body, url) {
    const given = String(body.path || "").trim(),
      fromUrl =
        (() => {
          try {
            return decodeURIComponent(path.posix.basename(url.pathname));
          } catch {
            return path.posix.basename(url.pathname);
          }
        })() || "下载文件";
    let target = await targetOf(workdir, { ...body, path: given || "." }, { write: true });
    const stat = await fs.promises.stat(target).catch(() => null);
    if (!given || /[\\/]$/.test(given) || stat?.isDirectory()) {
      // 网址末段解码后可能是「../」「..」或带 Windows 不许的字符：取最后一段、去掉怪字符，. 与 .. 一律换成默认名，不能借它落到目录外
      const base = path
        .basename(fromUrl)
        .replace(/[<>:"|?*\u0000-\u001f]/g, "_")
        .trim();
      target = path.join(target, base && base !== "." && base !== ".." ? base : "下载文件");
      target = await targetOf(workdir, { ...body, path: target }, { write: true });
    }
    return target;
  }
  // 只预检落点，不读正文、不发下载请求。走实际工具同一套路径门禁，不给被范围拦住的路径送审。
  const handleFileScreen = jsonRoute(async body => {
    if (body.permission !== "review" || body.sandbox !== true || body.roam !== true) return { outside: null };
    const workdir = resolveWorkdir(body.workdir),
      file =
        body.download === true
          ? await downloadTarget(workdir, body, downloadUrl(body.url))
          : await targetOf(workdir, body, { write: true });
    if (pathIsInside(workdir, file)) return { outside: null };
    return { outside: file };
  }, failed);
  const handleWorkDownload = jsonRoute(async (body, req, res) => {
    // 页面停了就别再动文件：排队等锁时停下，锁到手也不写（见 locks.js）
    const signal = requestSignal(res),
      workdir = resolveWorkdir(body.workdir),
      url = downloadUrl(body.url),
      target = await downloadTarget(workdir, body, url);
    const started = Date.now(),
      { response } = await fetchPublicResponse(url.href, {
        timeout: 120000,
        signal,
        allowLoopback: true,
        allowPrivate: body.allowPrivate === true,
        allowPrivateFirstHop: body.allowPrivateFirstHop === true
      });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw Error(`对方返回 ${response.status}`);
    }
    const length = Number(response.headers.get("content-length") || 0);
    if (length > DOWNLOAD_LIMIT) {
      await response.body?.cancel().catch(() => {});
      throw Error(`文件超过 ${DOWNLOAD_LIMIT / 1048576} MB`);
    }
    const { buffer, truncated } = await readLimitedBytes(response, DOWNLOAD_LIMIT);
    if (truncated) throw Error(`文件超过 ${DOWNLOAD_LIMIT / 1048576} MB`);
    const { release } = await lockTarget(workdir, body, target, signal);
    try {
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      const extension = path.extname(target),
        stem = target.slice(0, target.length - extension.length);
      // 挑名与落盘是一步：独占创建（wx），名字被占了（别的下载、别处刚写的）就顺延到下一个序号，不会两份落进同一个名字
      let file = target;
      for (let n = 2; ; n++)
        try {
          // 顺延的名字也是实际写入的落点，照常走完整路径门禁。
          file = await targetOf(workdir, { ...body, path: file }, { write: true });
          signal.throwIfAborted();
          await fs.promises.writeFile(file, buffer, { flag: "wx" });
          break;
        } catch (error) {
          if (error.code !== "EEXIST") throw Error(describeFsError(error, shownPath(workdir, file)));
          file = `${stem} (${n})${extension}`;
        }
      return {
        path: shownPath(workdir, file),
        bytes: buffer.length,
        type: (response.headers.get("content-type") || "").split(";")[0].trim(),
        durationMs: Date.now() - started
      };
    } finally {
      release();
    }
  }, failed);
  return {
    "POST /api/work/file-screen": handleFileScreen,
    "POST /api/work/write": handleWorkWrite,
    "POST /api/work/read": handleWorkRead,
    "POST /api/work/edit": handleWorkEdit,
    "POST /api/work/download": handleWorkDownload
  };
};
