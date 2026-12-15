import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { load } from "./harness.mjs";

const trail = load(["stepHtml"]);

test("文件报错收在可开合的行迹里：题头只报原因，详情仍可查", () => {
  const raw = "目录之外的路径必须是完整的绝对路径：<bad>";
  const step = { id: "read", name: "read_file", status: "error", result: raw, errorDetail: raw };
  const html = trail.stepHtml(step);
  const [head, detail] = html.split('<div class="tool-note tool-error-detail">');
  assert.match(head, /folded foldable/);
  assert.match(head, />需要绝对路径<\/span>/);
  assert.doesNotMatch(head, /&lt;bad&gt;/);
  assert.match(detail, /&lt;bad&gt;/);
  assert.match(trail.stepHtml({ ...step, errorDetail: undefined }), /tool-error-detail/);
});

test("裸标签是读图失败，不盖掉具名守；命令非零是已运行，不是绿勾或工具失败", () => {
  const step = { id: "command", name: "run_command", status: "error", title: "test", result: "守拦下" };
  assert.match(trail.stepHtml(step), />读图失败，未执行<\/span>/);
  assert.match(trail.stepHtml({ ...step, result: "守拦下 · 只读目录" }), />守拦下 · 只读目录<\/span>/);
  const ran = { ...step, status: "done", result: "退出码 1 · 0.5s", exitCode: 1, output: "no matches" };
  const html = trail.stepHtml(ran);
  assert.match(html, /aria-label="已运行，退出码非零">–/);
  assert.match(html, /no matches/);
  assert.doesNotMatch(html, /tool-state (?:done|failed)/);
  assert.match(trail.stepHtml({ ...ran, exitCode: 0 }), /tool-state done/);
  assert.match(trail.stepHtml({ ...ran, status: "error" }), /tool-state failed/);
});

test("英文行迹有短标题与可打开的读图失败详情", () => {
  const script = readFileSync(new URL("../../i18n/en.js", import.meta.url), "utf8");
  globalThis.YAN_EN = new Function(`${script}\nreturn YAN_EN;`)();
  try {
    const en = load(["stepHtml"]);
    const step = {
      id: "guard",
      name: "run_command",
      title: "test",
      status: "error",
      result: "守拦下",
      errorDetail: "未能读取工作目录的图：offline"
    };
    const html = en.stepHtml(step);
    assert.match(html, /Could not read the graph; not run/);
    assert.match(html, /Could not read the working folder&#39;s graph: offline/);
  } finally {
    delete globalThis.YAN_EN;
  }
});
