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

// 报告 08 续：渲染按表头补齐出空格子，原文那一行只有一格。只补一格会把这一格挤到第二列去
test("改的是第四列：缺的中间几格一并补出，字落在那一列上", () => {
  const f = load(["editMarkdownTableCell", "tableRowCells"]);
  const block = "| a | b | c | d |\n| --- | --- | --- | --- |\n| 1 |";
  const out = f.editMarkdownTableCell(block, 1, 3, "X");
  assert.equal(out, "| a | b | c | d |\n| --- | --- | --- | --- |\n| 1 | | | X |");
  const cells = f.tableRowCells(out.split("\n")[2]).map(cell => cell.text);
  assert.deepEqual(cells, ["1", "", "", "X"], "X 要落在第四列");
  // 没有首尾竖线的行同样照列对位
  assert.equal(f.editMarkdownTableCell("| a | b | c |\n| --- | --- | --- |\n1", 1, 2, "X"), "| a | b | c |\n| --- | --- | --- |\n1 | | X");
});

test("格里的竖线写回时转义，空值仍留一格", () => {
  const f = load(["editMarkdownTableCell"]);
  const block = "| a | b |\n| --- | --- |\n| 1 | 2 |";
  assert.equal(f.editMarkdownTableCell(block, 0, 0, "x|y"), "| x\\|y | b |\n| --- | --- |\n| 1 | 2 |");
  assert.equal(f.editMarkdownTableCell(block, 0, 1, ""), "| a |   |\n| --- | --- |\n| 1 | 2 |");
});

// 写回与读回同一套口径：读取按「前面连着奇数个反斜杠才算转义」，写回就照这个数补
test("反斜杠连在竖线或行尾：写成偶数个，读回来还是这一格", () => {
  const f = load(["tableCellText", "tableRowCells"]);
  assert.equal(f.tableCellText("a|b"), "a\\|b");
  // 一格文字里本是「反斜杠 + 竖线」：补成两个反斜杠再加转义，读回来仍是一个反斜杠加一条竖线
  assert.equal(f.tableCellText("a\\|b"), "a\\\\\\|b");
  assert.equal(f.tableRowCells(`| ${f.tableCellText("a\\|b")} |`).length, 1, "没有被拆成两格");
  // 末尾落单的反斜杠会吃掉这一格后面的竖线：成对写
  assert.equal(f.tableCellText("a\\"), "a\\\\");
  assert.deepEqual(
    f.tableRowCells(`| ${f.tableCellText("a\\")} | x |`).map(cell => cell.text),
    ["a\\\\", "x"]
  );
});
