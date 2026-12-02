import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { compileFunction, Script } from "node:vm";

const require = createRequire(import.meta.url);
const cjsParameters = ["exports", "require", "module", "__filename", "__dirname"];

function withFilename(file, check) {
  try {
    check();
  } catch (error) {
    throw new Error(`语法检查失败：${file}\n${error.stack || error}`, { cause: error });
  }
}

export function checkSyntax(root) {
  const files = [
    "server.js",
    "web/theme-boot.js",
    "web/preview-runtime.js",
    ...readdirSync(path.join(root, "prompts"))
      .filter(f => f.endsWith(".js"))
      .map(f => `prompts/${f}`),
    ...["src", "server"].flatMap(dir =>
      existsSync(path.join(root, dir))
        ? readdirSync(path.join(root, dir), { recursive: true })
            .filter(f => f.endsWith(".js"))
            .map(f => `${dir}/${f.split(path.sep).join("/")}`)
        : []
    )
  ].filter(file => existsSync(path.join(root, file)));

  for (const file of files) {
    withFilename(file, () => {
      const text = readFileSync(path.join(root, file), "utf8");
      // 桥接用 CommonJS 函数体；页面用 Script，不能把顶层 return 误当作合法。
      if (file === "server.js" || file.startsWith("server/")) compileFunction(text, cjsParameters, { filename: file });
      else new Script(text, { filename: file });
    });
  }
  // 单件过关还不够：只调用构建器拼接，仍不运行浏览器产物。顺序、闭包与严格模式取实际输出。
  const bundle = "support.js";
  withFilename(bundle, () => {
    const { bundleScript } = require(path.join(root, "server/build.js"));
    new Script(bundleScript().text, { filename: bundle });
  });
  return files.length;
}
