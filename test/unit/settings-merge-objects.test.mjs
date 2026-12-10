// 三方合并：对象型设置按一层字段合并，集合按每一处的增删分别认。两页同开时，后写者不该把别页已落盘的改动整份翻回去
// （生图专司的 Key、游目的浏览器、折起的目录）。同键两边都改过时仍取本页——「最后一次选择即结果」的口径照旧。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const f = load(["mergeConfig3"]);
const base = () => ({
  version: 1,
  settings: {
    dutyImage: { on: true, api: "openai", baseUrl: "https://example.com/v1", apiKey: "sk-旧", model: "m-old", modelList: [] },
    dutyReview: { on: false, api: "openai", baseUrl: "", apiKey: "", model: "", modelList: [] },
    stage: { browser: "edge", search: "bing" },
    collapsedRepos: ["a", "b"]
  },
  profiles: [],
  memory: { items: [] },
  drafts: {}
});
// 本页与别页各在基准之上动一处
const derive = (from, edit) => {
  const data = structuredClone(from);
  edit(data.settings);
  return data;
};

test("专司生图：别页填的 Key 与本页换的模型各留各的", () => {
  const b = base(),
    mine = derive(b, s => (s.dutyImage.model = "m-mine")),
    theirs = derive(b, s => {
      s.dutyImage.apiKey = "sk-新";
      s.dutyImage.baseUrl = "https://other.example.com/v1";
    });
  const merged = f.mergeConfig3(b, mine, theirs);
  assert.equal(merged.settings.dutyImage.apiKey, "sk-新", "别页已落盘的 Key 被翻回旧值");
  assert.equal(merged.settings.dutyImage.baseUrl, "https://other.example.com/v1");
  assert.equal(merged.settings.dutyImage.model, "m-mine", "本页换的模型没留住");
  assert.equal(merged.settings.dutyImage.on, true);
});

test("游目：browser 与 search 各改一处，两边都留", () => {
  const b = base(),
    mine = derive(b, s => (s.stage.browser = "chromium")),
    theirs = derive(b, s => (s.stage.search = "google"));
  const merged = f.mergeConfig3(b, mine, theirs);
  assert.equal(merged.settings.stage.browser, "chromium");
  assert.equal(merged.settings.stage.search, "google");
});

test("折起的目录：别页折的夹留着，本页新折的也留着；本页展开的才算数", () => {
  const b = base(), // 基准里折着 a、b
    mine = derive(b, s => (s.collapsedRepos = ["a"])), // 本页展开了 b
    theirs = derive(b, s => (s.collapsedRepos = ["a", "b", "c"])); // 别页又折了 c
  const merged = f.mergeConfig3(b, mine, theirs);
  assert.deepEqual([...merged.settings.collapsedRepos].sort(), ["a", "c"], "别页折的 c 应留着，本页展开的 b 也应是展开的");
});

test("同一字段两边都改过：本页胜出", () => {
  const b = base(),
    mine = derive(b, s => (s.dutyImage.apiKey = "sk-本页")),
    theirs = derive(b, s => (s.dutyImage.apiKey = "sk-别页"));
  assert.equal(f.mergeConfig3(b, mine, theirs).settings.dutyImage.apiKey, "sk-本页");
});

test("本页没动过的整份对象照旧取对方的；两边都没有的键不凭空造出来", () => {
  const b = base(),
    mine = structuredClone(b),
    theirs = derive(b, s => {
      s.dutyImage.model = "m-theirs";
      delete s.stage;
    });
  const merged = f.mergeConfig3(b, mine, theirs);
  assert.equal(merged.settings.dutyImage.model, "m-theirs");
  assert.equal(merged.settings.stage, undefined, "本页没动、对方删了：不该留一个空对象");
});

test("别页的目录配置损坏时，合并不吞掉本页的有效目录和其它改动", () => {
  const b = base(),
    mine = derive(b, s => {
      s.collapsedRepos = ["a", "b", "new"];
      s.stage.search = "google";
    }),
    theirs = derive(b, s => {
      s.collapsedRepos = {};
      s.dutyImage = "legacy";
    });
  const merged = f.mergeConfig3(b, mine, theirs);
  assert.deepEqual([...merged.settings.collapsedRepos], ["a", "b", "new"]);
  assert.equal(merged.settings.stage.search, "google");
  assert.equal(merged.settings.dutyImage.model, "m-old");
});
