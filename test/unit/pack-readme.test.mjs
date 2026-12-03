// 便携包里的 README：包内没有的目标改指 GitHub，包内有的照留；图片走 raw。
import { test } from "node:test";
import assert from "node:assert/strict";
import { portableReadme } from "../../pack/readme-links.mjs";

const has = file => ["README.en.md", "LICENSE"].includes(file);

test("包内没有的目标改指 GitHub，包内有的照留", () => {
  const text = "看[文档](docs/README.md)，英文看[English](README.en.md)，许可见[LICENSE](LICENSE)。";
  const out = portableReadme(text, { has });
  assert.ok(out.includes("](https://github.com/Master-Norna/yan/blob/main/docs/README.md)"));
  assert.ok(out.includes("](README.en.md)"));
  assert.ok(out.includes("](LICENSE)"));
});

test("锚点跟着过去，绝对链接与页内锚点不动", () => {
  const text = "[启动](docs/start.md#macos-便携包) [下载](https://example.com/x) [本页](#top)";
  const out = portableReadme(text, { has });
  assert.ok(out.includes("https://github.com/Master-Norna/yan/blob/main/docs/start.md#macos-便携包"));
  assert.ok(out.includes("https://example.com/x"));
  assert.ok(out.includes("](#top)"));
});

test("图片走 raw，Markdown 与 HTML 两种都改", () => {
  const text = '![图](assets/a.png) <img src="assets/b.png" alt="">';
  const out = portableReadme(text, { has });
  assert.ok(out.includes("https://raw.githubusercontent.com/Master-Norna/yan/main/assets/a.png"));
  assert.ok(out.includes("https://raw.githubusercontent.com/Master-Norna/yan/main/assets/b.png"));
});
