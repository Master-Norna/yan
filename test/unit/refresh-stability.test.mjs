import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

function makeTreeElement(tag = "div") {
  const classes = new Set(),
    attrs = new Map(),
    styles = new Map(),
    animations = [];
  const node = {
    tagName: tag.toUpperCase(),
    _children: [],
    dataset: {},
    parentElement: null,
    style: {
      setProperty: (k, v) => styles.set(k, String(v)),
      removeProperty: k => styles.delete(k)
    },
    classList: {
      add: (...names) => names.forEach(n => classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      toggle: (name, force) =>
        force === undefined
          ? classes.has(name)
            ? classes.delete(name)
            : classes.add(name)
          : force
            ? classes.add(name)
            : classes.delete(name),
      contains: name => classes.has(name)
    },
    get className() {
      return [...classes].join(" ");
    },
    set className(val) {
      classes.clear();
      for (const n of String(val || "")
        .split(/\s+/)
        .filter(Boolean))
        classes.add(n);
    },
    get children() {
      return this._children;
    },
    get childElementCount() {
      return this._children.length;
    },
    get firstElementChild() {
      return this._children[0] || null;
    },
    get nextElementSibling() {
      const siblings = this.parentElement?._children;
      if (!siblings) return null;
      const i = siblings.indexOf(this);
      return i >= 0 && i + 1 < siblings.length ? siblings[i + 1] : null;
    },
    setAttribute(k, v) {
      if (k === "class") this.className = v;
      else attrs.set(k, String(v));
    },
    getAttribute(k) {
      return k === "class" ? this.className : (attrs.get(k) ?? null);
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    append(...items) {
      for (const item of items) {
        if (item.parentElement) item.remove();
        item.parentElement = this;
        this._children.push(item);
      }
    },
    insertBefore(item, before) {
      if (item.parentElement) item.remove();
      item.parentElement = this;
      const idx = before ? this._children.indexOf(before) : -1;
      if (idx < 0) this._children.push(item);
      else this._children.splice(idx, 0, item);
      return item;
    },
    remove() {
      const siblings = this.parentElement?._children;
      if (!siblings) return;
      const i = siblings.indexOf(this);
      if (i >= 0) siblings.splice(i, 1);
      this.parentElement = null;
    },
    animate(keyframes, options) {
      const anim = { keyframes, options, onfinish: null, oncancel: null, cancel() {} };
      animations.push(anim);
      return anim;
    },
    animations
  };
  return node;
}

test("setHtmlIfChanged：内容没变时不重写 innerHTML，变了才写", () => {
  const { setHtmlIfChanged } = load(["setHtmlIfChanged"]);
  let writes = 0,
    value = "";
  const node = {
    get innerHTML() {
      return value;
    },
    set innerHTML(html) {
      writes++;
      value = html;
    }
  };
  assert.equal(setHtmlIfChanged(node, "<span>一</span>"), true);
  assert.equal(setHtmlIfChanged(node, "<span>一</span>"), false);
  assert.equal(writes, 1);
  assert.equal(setHtmlIfChanged(node, "<span>二</span>"), true);
  assert.equal(writes, 2);
});

test("renderClepsydra 与 renderQuota：数据与分档没变时不重画 SVG", ctx => {
  let list = [];
  const f = load([
    "document",
    "store",
    "renderClepsydra",
    "renderQuota",
    `setup: listFn => {
      runningBackground = listFn;
    }`
  ]);
  const { document, store } = f,
    origQuery = document.querySelector;
  const svgWrites = { clepsydra: 0, quota: 0 };
  const makeNode = (svgCounterKey = "") => {
    const classes = new Set(),
      attrs = new Map();
    return {
      textContent: "",
      dataset: {},
      classList: {
        add: n => classes.add(n),
        remove: n => classes.delete(n),
        toggle: (n, on) =>
          on === undefined ? (classes.has(n) ? classes.delete(n) : classes.add(n)) : on ? classes.add(n) : classes.delete(n),
        contains: n => classes.has(n)
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) ?? null,
      querySelector: sel => {
        if (sel === "svg") return nodes.get("clepsydra-svg");
        if (sel === ".clepsydra-btn") return nodes.get(".clepsydra-btn");
        if (sel === ".clepsydra-list") return nodes.get(".clepsydra-list");
        if (sel === ".clepsydra-n") return nodes.get(".clepsydra-n");
        if (sel === ".quota-label") return nodes.get(".quota-label");
        return makeNode();
      },
      set innerHTML(v) {
        if (svgCounterKey) svgWrites[svgCounterKey]++;
        this._html = v;
      },
      get innerHTML() {
        return this._html || "";
      }
    };
  };
  const nodes = new Map([
    ["#clepsydra", makeNode()],
    ["clepsydra-svg", makeNode("clepsydra")],
    [".clepsydra-btn", makeNode()],
    [".clepsydra-list", makeNode()],
    [".clepsydra-n", makeNode()],
    ["#quotaStatus", makeNode()],
    ["#quotaInk", makeNode("quota")],
    [".quota-label", makeNode()],
    ["#quotaText", makeNode()],
    ["#quotaNote", makeNode()]
  ]);
  document.querySelector = sel => nodes.get(sel) || makeNode();
  ctx.after(() => {
    document.querySelector = origQuery;
  });

  list = [
    {
      conversation: { id: "c1", title: "一" },
      message: { id: "m1" },
      step: { id: "s1", timer: { state: "waiting", durationMs: 60000 } },
      started: Date.now() - 5000
    }
  ];
  f.setup(() => list);
  f.renderClepsydra();
  f.renderClepsydra();
  assert.equal(svgWrites.clepsydra, 1);

  store.profiles = [{ id: "p1", name: "M", quota: "100k", usedTokens: 10000 }];
  store.settings.activeProfileId = "p1";
  f.renderQuota();
  f.renderQuota();
  assert.equal(svgWrites.quota, 1);
  store.profiles[0].usedTokens = 50000;
  f.renderQuota();
  assert.equal(svgWrites.quota, 2);
});

test("workPaintOpenDiff：同 diff 跳过重写；追加新一步时保留前面已有的 diff 节点与滚动位置", ctx => {
  let currentHtml = "";
  const f = load([
    "document",
    "work",
    "elementFrom",
    "syncDiffChildren",
    "workPaintOpenDiff",
    `setup: make => make({
      getStageShown: () => (stageShown = () => true),
      setHooks: (diffFn, elemFn, replyFn) => {
        stageShown = () => true;
        partTemplate.content = {};
        workDiffHtml = diffFn;
        elementFrom = elemFn;
        latestChangeReply = replyFn;
      }
    })`
  ]);
  const { document, work } = f,
    origQuery = document.querySelector;
  ctx.after(() => {
    document.querySelector = origQuery;
  });

  const stage = makeTreeElement("div"),
    diffRoot = makeTreeElement("div");
  diffRoot.className = "file-viewer-text change-diff";
  const head = makeTreeElement("div");
  head.className = "work-diff-head";
  head.outerHTML = '<div class="work-diff-head"><span>改动前</span><span>改动后</span></div>';
  const note1 = makeTreeElement("p");
  note1.className = "file-viewer-note";
  note1.outerHTML = '<p class="file-viewer-note">step1</p>';
  const tool1 = makeTreeElement("div");
  tool1.className = "tool-diff";
  tool1.outerHTML = '<div class="tool-diff">diff1</div>';
  diffRoot.append(head, note1, tool1);
  stage.append(diffRoot);
  stage.scrollTop = 42;
  stage.scrollLeft = 18;
  stage.querySelector = sel => (sel === ".change-diff" ? diffRoot : null);

  currentHtml = `<div class="file-viewer-text change-diff">${head.outerHTML}${note1.outerHTML}${tool1.outerHTML}</div>`;
  let parsedIndex = 0;
  f.setup(({ setHooks }) =>
    setHooks(
      () => currentHtml,
      html => {
        const root = makeTreeElement("div");
        root.className = "file-viewer-text change-diff";
        const tags =
          html.match(/<div class="work-diff-head">.*?<\/div>|<p class="file-viewer-note">.*?<\/p>|<div class="tool-diff">.*?<\/div>/g) ||
          [];
        for (const outer of tags) {
          const child = makeTreeElement(outer.startsWith("<p") ? "p" : "div");
          child.outerHTML = outer;
          child.id = ++parsedIndex;
          root.append(child);
        }
        return root;
      },
      () => ({ id: "r1" })
    )
  );
  document.querySelector = sel => (sel === "#fileViewerStage" ? stage : null);
  work.open = true;
  work.tabs = [{ path: "C:/w/a.md", diff: true }];
  work.active = 0;

  f.workPaintOpenDiff();
  assert.equal(diffRoot.children[2], tool1);

  currentHtml = `<div class="file-viewer-text change-diff">${head.outerHTML}${note1.outerHTML}${tool1.outerHTML}<p class="file-viewer-note">step2</p><div class="tool-diff">diff2</div></div>`;
  f.workPaintOpenDiff();
  assert.equal(diffRoot.children.length, 5);
  assert.equal(diffRoot.children[0], head);
  assert.equal(diffRoot.children[1], note1);
  assert.equal(diffRoot.children[2], tool1);
  assert.equal(diffRoot.children[4].outerHTML, '<div class="tool-diff">diff2</div>');
  assert.equal(stage.scrollTop, 42);
  assert.equal(stage.scrollLeft, 18);

  // 同样的 HTML 再次刷新，不会重建或改写节点
  const child4 = diffRoot.children[4];
  f.workPaintOpenDiff();
  assert.equal(diffRoot.children[4], child4);
});

test("renderModeSwitch：同态不重绘；非启动态切换言/行时走交叉淡入淡出动效", ctx => {
  const f = load([
    "document",
    "store",
    "renderModeSwitch",
    `setup: modeFn => {
      workMode = modeFn;
      store.settings.inkMotion = "on";
    }`
  ]);
  const { document } = f,
    origQuery = document.querySelector,
    origHasAttr = document.documentElement.hasAttribute;
  ctx.after(() => {
    document.querySelector = origQuery;
    document.documentElement.hasAttribute = origHasAttr;
  });

  let mode = false;
  f.setup(() => mode);
  document.documentElement.hasAttribute = () => false;

  const mark = makeTreeElement("span");
  mark.className = "brand-mark";
  mark.dataset.mode = "chat";
  const initialSvg = makeTreeElement("svg");
  initialSvg.className = "brush";
  mark.append(initialSvg);
  let innerWrites = 0;
  Object.defineProperty(mark, "innerHTML", {
    get: () => "",
    set(html) {
      innerWrites++;
      const next = makeTreeElement("svg");
      next.className = html.includes("brush") ? "brush" : "";
      mark._children = [];
      mark.append(next);
    }
  });
  mark.querySelector = sel => {
    if (sel.includes(":not(.brand-mark-old)")) return mark._children.find(c => !c.classList.contains("brand-mark-old")) || null;
    return mark._children[0] || null;
  };
  mark.querySelectorAll = sel => (sel === ".brand-mark-old" ? mark._children.filter(c => c.classList.contains("brand-mark-old")) : []);
  document.querySelector = sel => (sel === "#brandMark" ? mark : null);

  f.renderModeSwitch();
  assert.equal(innerWrites, 0);

  mode = true;
  f.renderModeSwitch();
  assert.equal(innerWrites, 1);
  assert.equal(mark.dataset.mode, "work");
  assert.equal(initialSvg.classList.contains("brand-mark-old"), true);
  assert.equal(initialSvg.animations.length, 1);
  assert.equal(mark._children[0].animations.length, 1);
  // 动效结束收走旧字节点
  initialSvg.animations[0].onfinish();
  assert.equal(mark._children.includes(initialSvg), false);
});
