import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("CSV/TSV 扫描记录行区间并保留未改行的原文格式", () => {
  const f = load(["scanDelimited", "parseDelimited", "serializeDelimitedCell", "serializeDelimitedRow"]);
  const source = '"name","note"\nAlice,"hello\nworld"\nBob,25\n';
  const scanned = f.scanDelimited(source, ",");
  assert.equal(scanned.trailingNewline, true);
  assert.deepEqual(scanned.rows, [
    ["name", "note"],
    ["Alice", "hello\nworld"],
    ["Bob", "25"]
  ]);
  assert.equal(source.slice(scanned.spans[0][0], scanned.spans[0][1]), '"name","note"');
  assert.equal(source.slice(scanned.spans[1][0], scanned.spans[1][1]), 'Alice,"hello\nworld"');
  assert.equal(source.slice(scanned.spans[2][0], scanned.spans[2][1]), "Bob,25");
  assert.deepEqual(f.parseDelimited(source, ","), scanned.rows);
});

test("CSV/TSV 序列化按需加引号并转义双引号", () => {
  const f = load(["serializeDelimitedCell", "serializeDelimitedRow"]);
  assert.equal(f.serializeDelimitedCell("plain", ","), "plain");
  assert.equal(f.serializeDelimitedCell("a,b", ","), '"a,b"');
  assert.equal(f.serializeDelimitedCell('a"b', ","), '"a""b"');
  assert.equal(f.serializeDelimitedCell("a\nb", ","), '"a\nb"');
  assert.equal(f.serializeDelimitedRow(["x\ty", "z"], "\t"), '"x\ty"\tz');
});

test("CSV/TSV 的单列空记录往返后仍是一条记录，不补出额外列", () => {
  const f = load(["scanDelimited", "serializeDelimitedCell", "serializeDelimitedRow"]);
  for (const split of [",", "\t"]) {
    const empty = f.serializeDelimitedRow([""], split);
    assert.equal(empty, '""');
    assert.equal(f.serializeDelimitedRow(["", ""], split), split);
    for (const newline of ["\n", "\r\n"]) {
      assert.deepEqual(f.scanDelimited(`a${split}b${newline}${empty}${newline}c`, split).rows, [["a", "b"], [""], ["c"]]);
      assert.deepEqual(f.scanDelimited(`a${newline}${empty}`, split).rows, [["a"], [""]]);
    }
  }
});

// 报告 09：只改一格时整表按有效行重拼，会把记录之间的物理空行与末尾空行吞掉。
// rebuildDelimited 按原记录跨度接回原文，未动的地方照原样留着。
function delimitedEntries(f, text, split, edits = {}) {
  const parsed = f.scanDelimited(text, split);
  const entries = parsed.rows.map((row, r) => ({
    index: r,
    text: edits[r] ?? text.slice(parsed.spans[r][0], parsed.spans[r][1])
  }));
  return { parsed, entries };
}

test("改一格保留记录之间的物理空行与末尾多个空行", () => {
  const f = load(["scanDelimited", "rebuildDelimited"]);
  const src = "h\nA\n\nB\n\n";
  const { parsed, entries } = delimitedEntries(f, src, ",", { 1: "new" });
  assert.equal(f.rebuildDelimited(src, parsed.spans, entries, parsed.trailingNewline), "h\nnew\n\nB\n\n");
  const tail = "h\nA\nB\n\n\n";
  const t = delimitedEntries(f, tail, ",", { 1: "new" });
  assert.equal(f.rebuildDelimited(tail, t.parsed.spans, t.entries, t.parsed.trailingNewline), "h\nnew\nB\n\n\n");
});

test("引号里的空记录与格内换行都照原样，CRLF 不被换成 LF", () => {
  const f = load(["scanDelimited", "rebuildDelimited"]);
  const empty = 'a\n""\nb\n';
  const e = delimitedEntries(f, empty, ",", { 0: "x" });
  assert.equal(f.rebuildDelimited(empty, e.parsed.spans, e.entries, e.parsed.trailingNewline), 'x\n""\nb\n');
  const quoted = 'h\n"x\ny"\nb\n';
  const q = delimitedEntries(f, quoted, ",", { 2: "B" });
  assert.equal(f.rebuildDelimited(quoted, q.parsed.spans, q.entries, q.parsed.trailingNewline), 'h\n"x\ny"\nB\n');
  const crlf = "h\r\nA\r\nB\r\n";
  const c = delimitedEntries(f, crlf, ",", { 1: "new" });
  assert.equal(f.rebuildDelimited(crlf, c.parsed.spans, c.entries, c.parsed.trailingNewline), "h\r\nnew\r\nB\r\n");
});

test("添一行、删一行都不把别的行带回来", () => {
  const f = load(["scanDelimited", "rebuildDelimited"]);
  const src = "h\nA\n\nB\n\n";
  const add = delimitedEntries(f, src, ",");
  const added = [...add.entries, { index: -1, text: "X" }];
  assert.equal(f.rebuildDelimited(src, add.parsed.spans, added, add.parsed.trailingNewline), "h\nA\n\nB\nX\n\n");
  const drop = add.entries.filter((_, r) => r !== 2);
  assert.equal(f.rebuildDelimited(src, add.parsed.spans, drop, add.parsed.trailingNewline), "h\nA\n\n");
});

// 接缝若按「上一条保留下来的记录到这一条之间」抄原文，被删的那几条正好夹在中间，会被一起接回来。
test("删中间一条、删首条都不把删掉的记录带回来", () => {
  const f = load(["scanDelimited", "rebuildDelimited"]);
  const src = "h\nA\nB\nC";
  const all = delimitedEntries(f, src, ",");
  const middle = all.entries.filter((_, r) => r !== 2);
  assert.equal(f.rebuildDelimited(src, all.parsed.spans, middle, all.parsed.trailingNewline), "h\nA\nC");
  const head = all.entries.filter((_, r) => r !== 0);
  assert.equal(f.rebuildDelimited(src, all.parsed.spans, head, all.parsed.trailingNewline), "A\nB\nC");
  const allGone = all.entries.filter(() => false);
  assert.equal(f.rebuildDelimited(src, all.parsed.spans, allGone, all.parsed.trailingNewline), "");
  // 连着删两条、中间本就隔着物理空行：空行归被删的那一段，不再带回来
  const gap = "h\nA\n\nB\n\nC\n";
  const g = delimitedEntries(f, gap, ",");
  const gapped = g.entries.filter((_, r) => r !== 2 && r !== 3);
  assert.equal(f.rebuildDelimited(gap, g.parsed.spans, gapped, g.parsed.trailingNewline), "h\nA\n\n");
});
