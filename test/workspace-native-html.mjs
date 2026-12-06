// 从工作区打开磁盘原件和未保存草稿；资源须由真实 iframe 加载，不模拟预览接口。
import { once } from "node:events";
import { mkdirSync, readFileSync, renameSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { PAGE, WORK, check, connect } from "./lib.mjs";

const root = `${WORK}/网页样本`,
  pages = `${root}/子页`,
  outside = `${WORK}/其它素材`,
  largeFile = "大页.html",
  draftFile = "便签.html";
const svg = width =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="16"><rect width="${width}" height="16" fill="red"/></svg>`;
mkdirSync(pages, { recursive: true });
mkdirSync(outside, { recursive: true });
for (const [file, content] of [
  [`${pages}/页 样式.css`, ":root { --sibling: page-css }"],
  [`${root}/共享.css`, ":root { --shared: project-css }"],
  [`${pages}/页脚本.js`, 'window.pageClassic = "page-classic";'],
  [`${root}/共享脚本.js`, 'window.sharedClassic = "project-classic";'],
  [`${pages}/页模块.js`, 'export const part = "page-module";'],
  [`${root}/共享模块.js`, 'export const part = "project-module";'],
  [
    `${pages}/入口.js`,
    'import { part as page } from "./页模块.js"; import { part as project } from "../共享模块.js"; window.previewModule = [page, project];'
  ],
  [`${pages}/数据.json`, '{"value":"project-json"}'],
  [`${pages}/credentials.json`, '{"value":"fixture-only"}'],
  [`${pages}/.hidden.json`, '{"value":"fixture-only"}'],
  [`${pages}/other.unknown`, "fixture-only"],
  [`${pages}/页 图.svg`, svg(42)],
  [`${root}/共享.svg`, svg(53)],
  [`${outside}/外部图.svg`, svg(64)]
]) {
  writeFileSync(file, content);
}

symlinkSync(path.resolve(outside), `${pages}/外部链接`, process.platform === "win32" ? "junction" : "dir");

// 单件上限用的样本：截断出一个体积过线的视频，不写真字节，建与删都只在元数据上。
const bigVideo = `${pages}/大视频.mp4`;
writeFileSync(bigVideo, "");
truncateSync(bigVideo, 257 * 1024 * 1024);

// 回环服务是唯一的站外地址。允许普通跨域 GET，并记实际到达的请求，避免把读不到响应误判成没发请求。
const networkHits = [];
const unrelated = createServer((req, res) => {
  networkHits.push(req.url);
  const image = req.url === "/image.svg";
  res.writeHead(200, { "Access-Control-Allow-Origin": "*", "Content-Type": image ? "image/svg+xml" : "application/json" });
  res.end(image ? svg(75) : '{"value":"unrelated-json"}');
});
unrelated.listen(0, "127.0.0.1");
await once(unrelated, "listening");
let browser;
try {
  const other = `http://127.0.0.1:${unrelated.address().port}`;
  const html = (tail, padding = "") => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>工作区网页样本</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="./页%20样式.css"><link rel="stylesheet" href="../共享.css">
<script src="./页脚本.js"></script><script src="../共享脚本.js"></script><script type="module" src="./入口.js"></script>
<script>
window.addEventListener('load', async () => {
  const blobUrl = URL.createObjectURL(new Blob([${JSON.stringify(svg(86))}], { type: 'image/svg+xml' }));
  const blobImage = new Image();
  const width = img => img.decode().then(() => img.naturalWidth, () => 0);
  blobImage.src = blobUrl;
  const read = url => fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(8000) });
  const [widths, blobWidth, json, network, api, withheld] = await Promise.all([
    Promise.all([...document.querySelectorAll('img')].map(width)),
    width(blobImage).finally(() => URL.revokeObjectURL(blobUrl)),
    read('./数据.json?v=1').then(res => res.json()).then(data => data.value).catch(() => null),
    read('${other}/data.json').then(res => res.status).catch(() => null),
    read('/api/bootstrap').then(res => res.status).catch(() => null),
    Promise.all(['./credentials.json', './.hidden.json', './other.unknown'].map(url => read(url).then(res => res.status)))
  ]);
  const style = getComputedStyle(document.documentElement);
  const denied = readParent => {
    try { readParent(); return false; } catch (error) { return error.name === 'SecurityError'; }
  };
  parent.postMessage({
    type: 'workspace-native-html',
    url: location.href,
    tail: document.querySelector('#tail')?.textContent,
    css: ['--sibling', '--shared'].map(name => style.getPropertyValue(name).trim()),
    classic: [window.pageClassic, window.sharedClassic],
    module: window.previewModule,
    json, widths, blobWidth, network, api, withheld,
    parentDomDenied: denied(() => parent.document),
    parentStorageDenied: denied(() => parent.localStorage)
  }, '*');
}, { once: true });
</script></head><body>
<img src="./页%20图.svg?v=2"><img src="../共享.svg">
<img src="./不存在.svg"><img src="../../其它素材/外部图.svg"><img src="${other}/image.svg"><img src="./外部链接/外部图.svg">
${padding}<p id="tail">${tail}</p></body></html>`;
  const disk = html("磁盘上的便签").replace('<meta charset="utf-8">', "");
  // 200 万字之后仍有可见文字；短文件另用来编辑，不依赖编辑器放宽上限。
  writeFileSync(`${pages}/${largeFile}`, html("长页的末尾", `<!--${"x".repeat(2050000)}-->`));
  writeFileSync(`${pages}/${draftFile}`, disk);

  browser = await connect();
  const { send, evalJs, waitFor } = browser;
  const query = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const click = async selector => {
    const node = query(selector);
    await waitFor(`!!${node}`);
    await evalJs(`${node}.click(); true`);
  };
  const frameSelector = "#fileViewerStage iframe";
  const editor = query("#fileViewerStage textarea.work-file-editor");
  const proof = async label => {
    try {
      await waitFor("window.htmlPreviews.length > 0");
    } catch (error) {
      const stage = await evalJs(`${query("#fileViewerStage")}?.innerHTML.slice(0, 400)`);
      throw Error(`${label}的预览 iframe 未回报：${stage}`, { cause: error });
    }
    return evalJs("window.htmlPreviews.shift()");
  };
  const open = async name => {
    await evalJs("window.htmlPreviews.length = 0; true");
    await click(`[data-work-file$="/${name}"]`);
    return proof(name);
  };
  const verify = (label, name, result, expectedTail) => {
    const { frameSrc, native, srcdoc, sandbox, origin, data } = result;
    const url = new URL(data.url);
    const prefix = /^\/work-preview\/[^/]+\/(.+)$/.exec(url.pathname);
    check(
      `${label}走原生预览路由，保留项目内路径`,
      native &&
        !srcdoc &&
        frameSrc === data.url &&
        url.origin === new URL(PAGE).origin &&
        !!prefix &&
        decodeURIComponent(prefix[1]) === `子页/${name}`,
      JSON.stringify({ native, srcdoc, frameSrc, url: data.url })
    );
    check(`${label}完整显示末尾文字`, data.tail === expectedTail, data.tail);
    check(`${label}载入同级和父级 CSS`, String(data.css) === "page-css,project-css", JSON.stringify(data.css));
    check(`${label}执行同级和父级 classic JS`, String(data.classic) === "page-classic,project-classic", JSON.stringify(data.classic));
    check(`${label}执行模块及同级和父级依赖`, String(data.module) === "page-module,project-module", JSON.stringify(data.module));
    check(`${label}可 fetch 项目内的 JSON`, data.json === "project-json", JSON.stringify(data.json));
    check(`${label}解码同级和父级图片`, String(data.widths.slice(0, 2)) === "42,53", JSON.stringify(data.widths));
    check(`${label}解码子页自己创建的 blob 图片`, data.blobWidth === 86, data.blobWidth);
    check(`${label}不加载缺失或项目外图片`, String(data.widths.slice(2, 4)) === "0,0", JSON.stringify(data.widths));
    check(
      `${label}脚本不能读父页 DOM 和存储`,
      sandbox === "allow-scripts" && origin === "null" && data.parentDomDenied && data.parentStorageDenied
    );
    check(`${label}不发送机密、隐藏和未知类型文件`, String(data.withheld) === "404,404,404", JSON.stringify(data.withheld));
    check(`${label}不跟指向外部的目录链接`, data.widths[5] === 0, JSON.stringify(data.widths));
    check(`${label}读不到桥接 bootstrap`, data.api === null || data.api === 403 || data.api === 404, JSON.stringify(data.api));
    check(
      `${label}的 fetch 和图片都不访问无关服务`,
      data.network === null && data.widths[4] === 0 && networkHits.length === 0,
      JSON.stringify({ status: data.network, width: data.widths[4], requests: networkHits })
    );
  };

  await send("Page.navigate", { url: PAGE });
  await evalJs(`window.htmlPreviews = []; addEventListener('message', e => {
    const frame = ${query(frameSelector)};
    if (frame && e.source === frame.contentWindow && e.data?.type === 'workspace-native-html') {
      htmlPreviews.push({ frameSrc: frame.src, native: frame.hasAttribute('data-work-html-preview'), srcdoc: frame.hasAttribute('srcdoc'), sandbox: [...frame.sandbox].join(' '), origin: e.origin, data: e.data });
    }
  }); true`);
  await evalJs(`document.querySelector('#newChat').click(); __yanState().settings.pendingWorkdir = ${JSON.stringify(root)}; true`);
  await click("#stagePin");
  await click("#stageWorkBtn");
  await click('[data-work-dir$="/子页"]');
  verify("磁盘长页", largeFile, await open(largeFile), "长页的末尾");

  const original = await open(draftFile);
  check("短页先显示磁盘原文", original.data.tail === "磁盘上的便签", original.data.tail);
  await click("[data-work-edit]");
  await waitFor(`!!${editor} && !${query(frameSelector)}`);
  await evalJs(`(() => {
    const field = ${editor};
    field.value = field.value.replace('磁盘上的便签', '尚未保存的便签');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    window.htmlPreviews.length = 0;
  })(); true`);
  await click('[data-work-raw="false"]');
  const draft = await proof("草稿");
  verify("未保存的草稿", draftFile, draft, "尚未保存的便签");
  check("预览草稿不改写磁盘原件", readFileSync(`${pages}/${draftFile}`, "utf8") === disk);
  renameSync(`${pages}/${draftFile}`, `${pages}/移走的便签.html`);
  await click('[data-work-raw="true"]');
  await waitFor(`!!${editor}`);
  await waitFor(`fetch(${JSON.stringify(draft.data.url)}).then(res => res.status === 404)`);
  check("切回源码即撤销上一份草稿预览地址", true);
  await click('[data-work-raw="false"]');
  const detached = await proof("原件移走后的草稿");
  check("原件移走也能预览未保存稿和相对图片", detached.data.tail === "尚未保存的便签" && detached.data.widths[0] === 42);
  // 单件上限：体积过线的文件由预览答 404；HEAD 只看状态，不下载那 257 MB。
  const bigUrl = new URL(detached.data.url);
  bigUrl.pathname = bigUrl.pathname.replace(/[^/]+$/, encodeURIComponent("大视频.mp4"));
  const bigHead = await fetch(bigUrl, { method: "HEAD" });
  check("超过单件上限的文件不由预览提供", bigHead.status === 404, bigHead.status);

  // 观察正常页面生命周期中的撤销请求；让请求照常发到本机测试桥接，不打印临时地址。
  const closeBeforeUnload = await evalJs(`(() => {
    const fetchBefore = window.fetch;
    window.previewCloses = [];
    window.fetch = async (url, init) => {
      const close = url === "/api/work/html-preview/close";
      if (close) previewCloses.push({ keepalive: init.keepalive, status: 0 });
      const response = await fetchBefore(url, init);
      if (close) previewCloses.at(-1).status = response.status;
      return response;
    };
    window.dispatchEvent(new Event("beforeunload"));
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    return previewCloses.length;
  })()`);
  check("可能取消的离页与进入往返缓存不撤销预览", closeBeforeUnload === 0, closeBeforeUnload);
  const closeOnPagehide = await evalJs(`(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    return previewCloses.length === 1 && previewCloses[0].keepalive === true;
  })()`);
  check("真正离页只发送一次 keepalive 撤销请求", closeOnPagehide === true);
  if (closeOnPagehide) await waitFor("previewCloses[0].status === 200");
} finally {
  browser?.close();
  unrelated.closeAllConnections();
  await new Promise(resolve => unrelated.close(resolve));
}
