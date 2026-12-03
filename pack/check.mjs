// 开发用：跑类型检查。仓库不把 TypeScript 作为依赖（运行与打包都不需要它），
// 原先每次 npm run check 都执行 npm i 访问 registry，离线或弱网时类型检查直接跑不了。
// 这里先认 node_modules 里已装的那一份（版本要钉住），齐全就直接跑；缺了才联网装一次。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const TYPESCRIPT = "5.6.3";
const TSC = path.join(ROOT, "node_modules", "typescript", "bin", "tsc");

function versionOf(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")).version || "";
  } catch {
    return "";
  }
}
const ready =
  fs.existsSync(TSC) &&
  versionOf(path.join(ROOT, "node_modules", "typescript", "package.json")) === TYPESCRIPT &&
  fs.existsSync(path.join(ROOT, "node_modules", "@types", "node", "package.json"));

if (!ready) {
  console.log(`装一次类型检查要用的 typescript@${TYPESCRIPT} 与 @types/node@22（之后可离线跑）`);
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const install = spawnSync(npm, ["i", "--no-save", "--no-package-lock", `typescript@${TYPESCRIPT}`, "@types/node@22"], {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32"
  });
  if (install.status !== 0) {
    console.error("没装上：联网后再跑一次 npm run check");
    process.exit(install.status || 1);
  }
}

for (const config of ["jsconfig.json", "jsconfig.server.json"]) {
  const result = spawnSync(process.execPath, [TSC, "-p", config], { cwd: ROOT, stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status || 1);
}
