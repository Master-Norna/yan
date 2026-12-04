// 便携包里的 README：包内没有的目标改指 GitHub，包内有的照留；图片走 raw。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { portableReadme } from "../../pack/readme-links.mjs";

const has = file => ["README.md", "README.en.md", "LICENSE", "web/icon.svg"].includes(file);
const here = path.dirname(fileURLToPath(import.meta.url));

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

test("HTML 的 a href 与 source srcset 也改，包内目标照留", () => {
  const text =
    '<a href="docs/models.md"><img src="assets/readme/local.svg" alt=""></a> ' +
    '<a href="LICENSE">许可</a> <a href="https://example.com/x">外链</a> ' +
    '<picture><source media="(prefers-reduced-motion: reduce)" srcset="assets/readme/seal-yan.svg"><img src="assets/readme/seal-yan.gif"></picture>';
  const out = portableReadme(text, { has });
  assert.ok(out.includes('<a href="https://github.com/Master-Norna/yan/blob/main/docs/models.md">'));
  assert.ok(out.includes('<a href="LICENSE">'));
  assert.ok(out.includes('<a href="https://example.com/x">'));
  assert.ok(out.includes('srcset="https://raw.githubusercontent.com/Master-Norna/yan/main/assets/readme/seal-yan.svg"'));
  assert.ok(out.includes('src="https://raw.githubusercontent.com/Master-Norna/yan/main/assets/readme/seal-yan.gif"'));
  assert.ok(out.includes('src="https://raw.githubusercontent.com/Master-Norna/yan/main/assets/readme/local.svg"'));
});

test("srcset 的多个候选与倍数说明都保留", () => {
  const text = '<img srcset="assets/a.png 1x, assets/b.png 2x" src="assets/a.png">';
  const out = portableReadme(text, { has });
  assert.ok(
    out.includes(
      'srcset="https://raw.githubusercontent.com/Master-Norna/yan/main/assets/a.png 1x, https://raw.githubusercontent.com/Master-Norna/yan/main/assets/b.png 2x"'
    )
  );
});

// 用仓库里真实的两份 README 验，不再只拿合成片段：换完之后，凡是相对地址都必须落在包内
for (const name of ["README.md", "README.en.md"]) {
  test(`真实的 ${name} 换完不再留指向包外的相对地址`, () => {
    const out = portableReadme(readFileSync(path.join(here, "../../", name), "utf8"), { has });
    const targets = [...out.matchAll(/(?:href|src|srcset)=["']([^"']+)["']/g), ...out.matchAll(/!?\[[^\]]*\]\(([^)\s]+)\)/g)]
      .flatMap(match => match[1].split(","))
      .map(value => value.trim().split(/\s+/)[0])
      .filter(Boolean);
    for (const target of targets) {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target)) continue;
      const file = target.split("#")[0].replace(/^\.\//, "");
      assert.ok(has(file), `${name} 里还留着指向包外的相对地址：${target}`);
    }
  });
}
