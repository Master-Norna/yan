// prompts/README.md 的表格要列出 prompts/ 下每一份 .js：新添一份提示词文件却忘了记，这条会红。
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

test("prompts/README.md 的表格列出了 prompts/ 下每一份 .js", () => {
  const dir = fileURLToPath(new URL("../../prompts/", import.meta.url)),
    readme = readFileSync(dir + "README.md", "utf8");
  const missing = readdirSync(dir)
    .filter(name => name.endsWith(".js"))
    .filter(name => !readme.includes("`" + name + "`"));
  assert.deepEqual(missing, []);
});
