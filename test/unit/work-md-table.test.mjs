import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

// 报告 08：改 Markdown 表格一格时，整表从显示矩阵重建会把表头之外多出来的格、别格的行内格式一并抹掉。
// 写回只替换目标格所在的原文区间。

test("表格行按原文切格：转义的竖线不是分隔，首尾竖线不算空格子", () => {
  const f = load(["tableRowCells"]);
  assert.deepEqual(
    f.tableRowCells("| a | b |").map(c => c.text),
    ["a", "b"]
  );
  assert.deepEqual(
    f.tableRowCells("a | b").map(c => c.text),
    ["a", "b"]
  );
  assert.deepEqual(
    f.tableRowCells("|a\\|b|c|").map(c => c.text),
    ["a\\|b", "c"]
  );
  assert.deepEqual(
    f.tableRowCells("|1|2|lost|").map(c => c.text),
    ["1", "2", "lost"]
  );
  // 掐掉两侧空白后给出的是格文字在行内的区间
  const line = "|  spaced  | x |";
  const cell = f.tableRowCells(line)[0];
  assert.equal(line.slice(cell.start, cell.end), "spaced");
});

test("改一格只换那一格，表头之外多出来的格与别行原样留着", () => {
  const f = load(["editMarkdownTableCell"]);
  const block = "| a | b |\n| --- | --- |\n| 1 | 2 | lost |";
  assert.equal(f.editMarkdownTableCell(block, 0, 0, "x"), "| x | b |\n| --- | --- |\n| 1 | 2 | lost |");
  assert.equal(f.editMarkdownTableCell(block, 1, 1, "Y"), "| a | b |\n| --- | --- |\n| 1 | Y | lost |");
  // 表体第一行的下标是 1（中间隔着分隔行），不能落到分隔行上
  assert.equal(f.editMarkdownTableCell(block, 1, 1, "Z"), "| a | b |\n| --- | --- |\n| 1 | Z | lost |");
});

test("补出来的空格子写回时补在行尾，原有各格一字不动", () => {
  const f = load(["editMarkdownTableCell"]);
  const block = "| a | b | c |\n| --- | --- | --- |\n|1|2|";
  assert.equal(f.editMarkdownTableCell(block, 1, 2, "v"), "| a | b | c |\n| --- | --- | --- |\n|1|2| v |");
  // 没有首尾竖线的行也能补
  assert.equal(f.editMarkdownTableCell("a | b\n--- | ---\n1", 1, 1, "2"), "a | b\n--- | ---\n1 | 2");
});

test("格里的竖线写回时转义，空值仍留一格", () => {
  const f = load(["editMarkdownTableCell"]);
  const block = "| a | b |\n| --- | --- |\n| 1 | 2 |";
  assert.equal(f.editMarkdownTableCell(block, 0, 0, "x|y"), "| x\\|y | b |\n| --- | --- |\n| 1 | 2 |");
  assert.equal(f.editMarkdownTableCell(block, 0, 1, ""), "| a |   |\n| --- | --- |\n| 1 | 2 |");
});
