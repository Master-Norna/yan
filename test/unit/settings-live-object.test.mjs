// 设置页正编辑的模型卡与专司卡：配置被别处换进来（adoptConfig 整份换 store.settings / store.profiles，
// 而输入框聚焦时故意不重画）之后，事件监听里若还攥着换配置前的那个对象，接着打的字就静默进了脱队的对象——
// metaOf() 不变、不存盘，画面照旧显示，直到下次重画那一刻突然回退。
// 与预设卡（30-presets.js）、记忆编辑器同一个写法：事件里按 id 现查，不攥对象。
import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

const names = [
  "bindModelSettings",
  "bindDutySettings",
  "adoptConfig",
  "metaOf",
  "store",
  "bootstrap",
  "document",
  `setup: () => {
    bootstrap.store = { root: "test" };
    store.profiles = [{ id: "p1", name: "原名", model: "m-1", apiKey: "", quota: "", usedTokens: 0 }];
    store.settings.activeProfileId = "p1";
    const query = document.querySelector,
      queryAll = document.querySelectorAll,
      handlers = {};
    const sink = () => ({ value: "", textContent: "", innerHTML: "", addEventListener: () => {}, setAttribute: () => {}, removeAttribute: () => {} });
    const fields = ["name", "model", "apiKey", "baseUrl", "quota", "temperature", "maxTokens", "usedTokens", "contextWindow", "reasoningLevels"].map(
      name => {
        const node = { dataset: { field: name }, value: "" };
        node.addEventListener = (type, fn) => (handlers["profile:" + name] = fn);
        return node;
      }
    );
    const profileCard = {
      dataset: { profileCard: "p1" },
      open: false,
      addEventListener: () => {},
      querySelectorAll: selector => (selector === "[data-field]" ? fields : []),
      querySelector: selector => (/data-quota-|profile-|model-select/.test(selector) && selector !== "[data-model-select]" ? sink() : null)
    };
    const dutyCard = id => ({
      dataset: { duty: id },
      open: false,
      addEventListener: () => {},
      querySelectorAll: selector =>
        selector === "[data-duty-field]"
          ? ["baseUrl", "apiKey", "model"].map(name => {
              const node = { dataset: { dutyField: name }, value: "" };
              node.addEventListener = (type, fn) => (handlers["duty:" + name] = fn);
              return node;
            })
          : [],
      querySelector: selector => (selector === "[data-duty-select]" ? null : sink())
    });
    const duties = [dutyCard("review"), dutyCard("image")];
    document.querySelectorAll = selector =>
      selector === "[data-profile-card]" ? [profileCard] : selector === "[data-duty]" ? duties : queryAll(selector);
    document.querySelector = selector => (selector === "[data-chatgpt-account]" ? null : query(selector));
    bindUsageCard = renderSettings = saveStore = saveStoreSoon = renderHeader = renderHistory = () => {};
    renderQuota = applyAppearance = refreshTrailAppearance = writeMeta = refreshChatgptAccount = updateContextGauge = () => {};
    bindModelSettings();
    bindDutySettings();
    return {
      writeProfile: (field, value) => handlers["profile:" + field]({ target: { dataset: { field }, value } }),
      writeDuty: (field, value) => handlers["duty:" + field]({ target: { dataset: { dutyField: field }, value } }),
      restore: () => {
        document.querySelector = query;
        document.querySelectorAll = queryAll;
      }
    };
  }`
];

test("模型卡：配置换进来之后，打的字仍落到表里那一份", () => {
  const f = load(names);
  const ctx = f.setup();
  try {
    const config = structuredClone(f.metaOf());
    config.profiles[0].name = "别页改的名";
    f.adoptConfig(config, Date.now());
    assert.equal(f.metaOf().profiles[0].name, "别页改的名");
    ctx.writeProfile("name", "本页改的名");
    assert.equal(f.metaOf().profiles[0].name, "本页改的名", "打的字进了换配置前的旧对象，没落到表里");
    ctx.writeProfile("apiKey", "sk-本页");
    assert.equal(f.metaOf().profiles[0].apiKey, "sk-本页");
  } finally {
    ctx.restore();
  }
});

test("专司卡：配置换进来之后，Key 与模型仍写到这一职上", () => {
  const f = load(names);
  const ctx = f.setup();
  try {
    const config = structuredClone(f.metaOf());
    config.settings.dutyImage.apiKey = "sk-别页";
    config.settings.dutyImage.model = "别页选的";
    f.adoptConfig(config, Date.now());
    assert.equal(f.metaOf().settings.dutyImage.apiKey, "sk-别页");
    ctx.writeDuty("apiKey", "sk-本页");
    ctx.writeDuty("model", "本页选的");
    assert.equal(f.metaOf().settings.dutyImage.apiKey, "sk-本页", "写的 Key 进了换配置前的旧对象");
    assert.equal(f.metaOf().settings.dutyImage.model, "本页选的");
    // 审查那一职不受影响
    assert.equal(f.metaOf().settings.dutyReview.apiKey, "");
  } finally {
    ctx.restore();
  }
});
