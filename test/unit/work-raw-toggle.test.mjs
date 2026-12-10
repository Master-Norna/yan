// 工作区工具条上那枚「览 / 源」：只在真能切的时候挂。
// 未进编辑的表格（CSV/TSV）预览只解析原件开头一段（最多 400 行、200 万字符），交不出全份原文，
// 所以那两枚对它只在编辑态出现（与 .ipynb 同款）；挂上却什么也不变，等于状态符号说假话。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const tab = (path, extra = {}) => ({ path, diff: false, raw: false, pinned: true, ...extra });

test("未进编辑的 CSV / TSV 不挂「览 / 源」", () => {
  const f = load(["workRawToggleHtml"]);
  for (const path of ["数据.csv", "数据.tsv", "上层/表.CSV"]) assert.equal(f.workRawToggleHtml(tab(path), false), "", path);
});

test("进了编辑的 CSV / TSV 挂上两枚，前一枚仍叫「表格」", () => {
  const f = load(["workRawToggleHtml"]);
  for (const path of ["数据.csv", "数据.tsv"]) {
    const html = f.workRawToggleHtml(tab(path), true);
    assert.match(html, /data-work-raw="false" aria-pressed="true" title="表格"/, path);
    assert.match(html, /data-work-raw="true" aria-pressed="false" title="源码"/, path);
  }
});

test("Markdown 与 HTML 没进编辑也能切源码（那一路给的是全份正文）", () => {
  const f = load(["workRawToggleHtml"]);
  for (const path of ["说明.md", "网页.html"]) {
    const html = f.workRawToggleHtml(tab(path), false);
    assert.match(html, /data-work-raw="false"/, path);
    assert.match(html, /data-work-raw="true"/, path);
    assert.match(html, /title="预览"/, path);
  }
});

test(".ipynb 与表格同款：只在编辑态挂", () => {
  const f = load(["workRawToggleHtml"]);
  assert.equal(f.workRawToggleHtml(tab("笔记.ipynb"), false), "");
  assert.match(f.workRawToggleHtml(tab("笔记.ipynb"), true), /data-work-raw="true"/);
});

test("纯文本、改动页签与没有页签时都不挂", () => {
  const f = load(["workRawToggleHtml"]);
  assert.equal(f.workRawToggleHtml(tab("日志.txt"), false), "");
  assert.equal(f.workRawToggleHtml(tab("日志.txt"), true), "");
  assert.equal(f.workRawToggleHtml({ path: "说明.md", diff: true, raw: false }, false), "");
  assert.equal(f.workRawToggleHtml(null, false), "");
});

test("按下状态照页签记的那一枚走", () => {
  const f = load(["workRawToggleHtml"]);
  const html = f.workRawToggleHtml(tab("说明.md", { raw: true }), false);
  assert.match(html, /data-work-raw="false" aria-pressed="false"/);
  assert.match(html, /data-work-raw="true" aria-pressed="true"/);
});
