import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

// 点名技能的说明超长时不再拦下整条消息（2026-12-01 用户定：发出去，让它知道自己读不到）。
// 照常发出，问句里写明是「本答读不到」，还是「先用 read_document 翻阅」。
const page = () => load(["messageForApi", "inlineTextBudget"]);
const skillOf = (data, name = "长技能.md") => ({
  id: "s1",
  kind: "text",
  name,
  size: data.length,
  tokens: data.length,
  skill: "长技能",
  data
});
const textOf = entry =>
  entry.content
    .filter(part => part.type === "text")
    .map(part => part.text)
    .join("\n");

test("技能说明超预算时照发，并写明读不到、或先翻阅", async () => {
  const f = page(),
    message = { id: "m1", role: "user", content: "照这个做", attachments: [skillOf("技".repeat(500))] };
  const read = readable => f.messageForApi(message, true, 100, true, {}, readable);
  const without = textOf(await read(false));
  assert.match(without, /本答没有翻阅文档的工具，读不到它的内容/);
  assert.doesNotMatch(without, /先用 read_document/);
  assert.match(textOf(await read(true)), /先用 read_document 翻阅附件 长技能\.md/);
  // 没给判据的旧调用处按「有」说，与原来的话一致
  assert.match(textOf(await read(undefined)), /先用 read_document/);
  // 照发：用户的话仍在，没有被拦回草稿
  assert.match(without, /照这个做/);
});

test("技能先占内联预算：普通文本附件排在前面也不挤掉它", async () => {
  const f = page(),
    plain = { id: "t1", kind: "text", name: "资料.txt", size: 300, tokens: 300, data: "文".repeat(300) },
    skill = skillOf("技".repeat(400)),
    message = { id: "m2", role: "user", content: "看看", attachments: [plain, skill] },
    text = textOf(await f.messageForApi(message, true, 500, true, {}, true));
  // 400 字的技能整份送出；800 字放不下的资料只剩一行（不预占的话，排在前面的它会把技能挤掉）
  assert.match(text, /技{40}/);
  assert.doesNotMatch(text, /文{40}/);
  assert.match(text, /\[附件 资料\.txt：文本 300 字，过长未随消息附上[^\]]*\]/);
});

test("同问的普通文本附件共用预算，后一件超出即只给一行", async () => {
  const f = page(),
    one = { id: "t1", kind: "text", name: "一.txt", size: 300, tokens: 300, data: "一".repeat(300) },
    two = { id: "t2", kind: "text", name: "二.txt", size: 300, tokens: 300, data: "二".repeat(300) },
    message = { id: "m3", role: "user", content: "都看看", attachments: [one, two] },
    text = textOf(await f.messageForApi(message, true, 400, true, {}, true));
  assert.match(text, /一{40}/);
  assert.doesNotMatch(text, /二{40}/);
  assert.match(text, /\[附件 二\.txt：文本 300 字，过长未随消息附上/);
});
