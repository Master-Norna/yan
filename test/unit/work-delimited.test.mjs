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
