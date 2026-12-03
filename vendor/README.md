# vendor

随项目本地分发的第三方前端库。言不加载任何在线资源（页面的 CSP 只许本机），开页、离线与导出独立作品时都取这里的文件。

| 文件 | 库 | 版本 | 许可 | 何时载入 |
| --- | --- | --- | --- | --- |
| `marked.umd.js` | marked | 18.0.13 | MIT | 首页（解析正文 Markdown） |
| `purify.min.js` | DOMPurify | 3.4.15 | Apache-2.0 | 首页（净化正文 HTML） |
| `highlight.min.js` | highlight.js | 11.12.0 | BSD-3-Clause | 首页（代码高亮） |
| `katex/` | KaTeX | 0.18.7 | MIT | 样式随首页（约 24 KB），脚本与字体在首次遇到公式时才载 |
| `pdf.min.js`、`pdf.worker.min.js`、`cmaps/`、`standard_fonts/` | PDF.js | 3.11.174 | Apache-2.0 | 首次预览 PDF 时；cmaps 与 standard_fonts 由 worker 按需取 |
| `echarts.min.js` | Apache ECharts | 5.6.1 | Apache-2.0 | 交互块里写了 `<script src="yan:echarts">` 时 |
| `mermaid.min.js` | Mermaid | 11.17.2 | MIT | 交互块里写了 `<pre class="mermaid">` 或 `yan:mermaid` 时 |

许可全文在各库的 `*-LICENSE.txt`；KaTeX 的在 `katex/KATEX-LICENSE.txt`，PDF.js 的 `standard_fonts/` 另有 Foxit 与 Liberation 两份字体许可。

## 约定

- 这里的文件是上游 dist 原样，不手改；换版本整件替换。
- 新增一库或换版本，四处一起改：本表、`src/17-settings/60-guide.js` 的 `CREDITS`（设置 → 文档末页列给用户看）、引用它的地方（`web/index.html`、`web/preview-runtime.js` 的 `LIBS`、`src/03-ui-utils.js` 的懒加载表），以及导出独立作品时找许可证的名字——`src/04-markdown/10-html-app.js` 按「文件名大写 + `-LICENSE.txt`」找（`yan:mermaid` → `MERMAID-LICENSE.txt`），新库照这个名字放许可。
- 体积（2026-12 量，全目录约 8.4 MB）：Mermaid 3.5 MB、PDF.js 与它的资源约 3.3 MB、ECharts 1.0 MB、KaTeX 0.55 MB。首屏真正取走的只有 marked、DOMPurify、highlight.js（约 200 KB）与 KaTeX 的样式（约 24 KB），其余都在用到时才载。
- 升级注意：PDF.js 停在 3.11.174（2023），比现行版旧得多，升之前复核 `src/13-files/30-extract.js` 用到的接口与 `cmaps`、`standard_fonts` 的路径；KaTeX 的字体随 `katex.min.css` 里的相对路径走（`fonts/`），换时整个目录一起换。
