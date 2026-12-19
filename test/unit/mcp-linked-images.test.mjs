import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const { attachLinkedImages } = createRequire(import.meta.url)("../../server/mcp/index.js");

const PNG_BYTES = Buffer.from("89504e470d0a1a0a", "hex");

test("attachLinkedImages：支持 --output-dir= 等号写法，并拒绝越界路径", async t => {
  const base = mkdtempSync(path.join(tmpdir(), "yan-mcp-img-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = path.join(base, "cwd"),
    outDir = path.join(base, "shots"),
    outside = path.join(base, "secret");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(outDir, { recursive: true });
  mkdirSync(outside, { recursive: true });
  const shot = path.join(outDir, "page.png"),
    escaped = path.join(outside, "leak.png");
  writeFileSync(shot, PNG_BYTES);
  writeFileSync(escaped, PNG_BYTES);

  const result = {
    content: [{ type: "text", text: `- [Shot](${shot})\n- [Leak](${escaped})` }]
  };
  await attachLinkedImages(result, {
    command: "npx",
    cwd,
    args: ["@playwright/mcp", `--output-dir=${outDir}`]
  });
  const images = result.content.filter(item => item.type === "image");
  assert.equal(images.length, 1);
  assert.equal(images[0].mimeType, "image/png");
  assert.equal(images[0].data, PNG_BYTES.toString("base64"));
});
