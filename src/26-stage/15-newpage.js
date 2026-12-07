// 言 · 游目 · 万象：真实标签仍是 about:blank，只在宿主画一张纸。
// 随机种子与形变场随页签；没有网络、图片资源或常驻动画。
const STAGE_ART_GRID = 25;
const STAGE_ART_TAU = Math.PI * 2;
/** @param {number} seed */
function stageArtRandom(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
/** @param {number} pick */
function stageArtKind(pick) {
  return pick < 0.3 ? "mountain" : pick < 0.6 ? "flow" : pick < 0.8 ? "stars" : "echo";
}
/** @param {number} seed @param {string} kind @param {number} w @param {number} h */
function stageArtGeometry(seed, kind, w, h) {
  const random = stageArtRandom(seed),
    phase = random() * STAGE_ART_TAU,
    size = Math.min(w, h),
    cx = w * (0.67 + random() * 0.12),
    cy = h * (0.58 + random() * 0.13),
    tilt = -0.55 + random() * 0.6,
    radius = Math.hypot(w, h) * 0.67,
    narrow = w < 420;
  /** @type {{ points: number[], closed: boolean, red: boolean, opacity: number, width: number, dashed: boolean }[]} */
  const lines = [];
  /** @type {{ x: number, y: number, r: number, opacity: number, red: boolean }[]} */
  const dots = [];
  /** @param {number[]} points @param {number} i @param {boolean} closed @param {boolean} red @param {number} opacity @param {boolean} [dashed] */
  const line = (points, i, closed, red, opacity, dashed = false) => {
    lines.push({ points, closed, red, opacity, width: i % 8 === 0 ? 0.85 : 0.52, dashed });
  };
  if (kind === "stars") {
    // 更密的星云；按四档淡墨合批绘制，不为每颗星单独发一笔画布命令。
    const count = 3200 + Math.floor(random() * 800),
      rot = -0.55 + random() * 0.9,
      ca = Math.cos(rot),
      sa = Math.sin(rot);
    for (let i = 0; i < count; i++) {
      const t = i * 2.399963 + phase,
        r = Math.sqrt(i / count) * radius * (0.75 + random() * 0.31),
        x = r * Math.cos(t) * (narrow ? 0.7 : 1.15),
        y = r * Math.sin(t) * (narrow ? 1 : 0.75),
        red = i % 613 === 0;
      dots.push({
        x: w * 0.53 + x * ca - y * sa + 0.09 * r * Math.sin(t * 3 + phase),
        y: h * 0.51 + x * sa + y * ca,
        r: red ? 1.6 : 0.24 + random() * 0.56,
        opacity: red ? 0.68 : 0.13 + Math.floor(random() * 4) * 0.12,
        red
      });
    }
    for (let i = 0; i < 7; i++) {
      const points = [],
        r = ((i + 1) * radius) / 7;
      for (let j = 0; j <= 100; j++) {
        const t = (j / 100) * STAGE_ART_TAU,
          x = r * Math.cos(t) * (narrow ? 0.7 : 1.15),
          y = r * Math.sin(t) * (narrow ? 1 : 0.75);
        points.push(w * 0.53 + x * ca - y * sa, h * 0.51 + x * sa + y * ca);
      }
      line(points, i, true, false, 0.18, true);
    }
    return { lines, dots };
  }
  const count = 62 + Math.floor(random() * 13),
    rough = 0.12 + random() * 0.075,
    twist = 0.6 + random() * 0.8,
    amp = 0.17 + random() * 0.08;
  for (let i = 0; i < count; i++) {
    const u = i / (count - 1),
      points = [];
    for (let j = 0; j <= 128; j++) {
      const v = j / 128,
        t = v * STAGE_ART_TAU,
        r = 6 + u * radius;
      if (kind === "flow") {
        const axis = narrow ? h : w,
          cross = narrow ? w : h,
          base = cross * (0.5 + amp * Math.sin(v * 5.8 + phase * 0.3 - 1.4) + 0.12 * Math.cos(v * 9.1 + 0.3)),
          env = 0.23 + 0.85 * Math.sin(v * Math.PI + 1.7) ** 2,
          b = base + (u - 0.5) * cross * 0.92 * env + cross * 0.08 * Math.sin(v * 7 + u * 2.5),
          a = -axis * 0.15 + v * axis * 1.3;
        points.push(...(narrow ? [b, a] : [a, b]));
      } else {
        const echo = kind === "echo",
          a = (narrow && echo ? 1 : tilt) + u * (echo ? 0.18 : 0.45),
          ca = Math.cos(a),
          sa = Math.sin(a),
          f = 1 + rough * Math.cos(3 * t + phase + u) + 0.1 * Math.sin(2 * t + u * 1.5) + 0.045 * Math.sin(5 * t + u * 3);
        let x, y;
        if (echo) {
          x = r * Math.cos(t) * (1 + 0.3 * Math.cos(2 * t + u * twist * 4));
          y = r * 0.49 * Math.sin(t + u * 0.9) + r * 0.13 * Math.sin(3 * t + phase);
        } else {
          x = r * f * Math.cos(t) * 1.06 + 0.12 * r * Math.sin(2 * t);
          y = r * f * Math.sin(t) * 0.83 + 0.08 * r * Math.cos(3 * t + phase);
        }
        const driftX = echo ? 0 : size * 0.25 * u * u,
          driftY = echo ? 0 : size * 0.06 * Math.sin(u * 3.4);
        points.push(cx + x * ca - y * sa - driftX, cy + x * sa + y * ca + driftY);
      }
    }
    line(points, i, kind !== "flow", i === Math.floor(count * 0.57), kind === "flow" ? 0.39 : 0.25 + 0.32 * (1 - u));
  }
  return { lines, dots };
}
/** @typedef {{ seed: number, kind: string, dx: Float32Array, dy: Float32Array, query: string }} StageArtState */
/** @type {Map<string, StageArtState>} */
const stageArtPages = new Map();
let stageArtTab = "",
  stageArtFrame = 0,
  stageArtLast = 0,
  stageArtW = 0,
  stageArtH = 0,
  stageArtDpr = 1;
/** @type {ReturnType<typeof stageArtGeometry> | null} */
let stageArtScene = null;
/** @typedef {{ x: number, y: number }} StageArtPoint */
/** @typedef {{ from: StageArtPoint, to: StageArtPoint }} StageArtSegment */
/** @typedef {{ x: number, y: number, time: number }} StageArtPulse */
/** @type {StageArtSegment[]} */
const stageArtPending = [];
/** @type {StageArtPoint | null} */
let stageArtPointer = null;
/** @type {StageArtPulse[]} */
let stageArtPulses = [];
const STAGE_ART_PULSE_MS = 950;
// ＋ 开出来的新页：画好之后把光标交给它的搜索线，像地址栏一样等着输入；模型开页不置这一笔，不抢人正在打的字
let stageArtFocusNext = false;
function stageNewPageClaimFocus(on = true) {
  stageArtFocusNext = !!on;
}
function stageArtStop() {
  cancelAnimationFrame(stageArtFrame);
  stageArtFrame = 0;
  stageArtPending.length = 0;
  stageArtPointer = null;
  stageArtPulses = [];
}
function stageArtWake() {
  if (stageArtTab && !stageArtFrame && stageVisible()) stageArtFrame = requestAnimationFrame(stageArtDraw);
}
/** @param {string} id */
function stageNewPageSync(id) {
  for (const key of stageArtPages.keys()) if (!stage.tabs.has(key)) stageArtPages.delete(key);
  if (id === stageArtTab) {
    if (id && !stageVisible()) {
      stageArtStop();
      stageArtScene = null;
    } else if (id && !stageArtScene) stageArtResize();
    return;
  }
  stageArtStop();
  stageArtTab = id;
  stageArtScene = null;
  $("#stageView").classList.toggle("newpage", !!id);
  $("#stageNewPage").classList.toggle("hidden", !id);
  if (!id) return;
  if (!stageArtPages.has(id)) {
    stageArtPages.set(id, {
      seed: Math.floor(Math.random() * 0x100000000),
      kind: stageArtKind(Math.random()),
      dx: new Float32Array(STAGE_ART_GRID ** 2),
      dy: new Float32Array(STAGE_ART_GRID ** 2),
      query: ""
    });
  }
  const input = /** @type {HTMLInputElement} */ ($("#stageNewQuery"));
  input.value = stageArtPages.get(id).query;
  stageArtResize();
  if (stageArtFocusNext) {
    stageArtFocusNext = false;
    input.focus();
  }
}
function stageArtResize() {
  if (!stageArtTab || !stageVisible()) return;
  const canvas = /** @type {HTMLCanvasElement} */ ($("#stageNewArt")),
    state = stageArtPages.get(stageArtTab),
    w = canvas.clientWidth,
    h = canvas.clientHeight,
    dpr = Math.min(devicePixelRatio || 1, 1.5, Math.sqrt(2500000 / Math.max(1, w * h)));
  if (!state || !w || !h) return;
  if (stageArtScene && stageArtW === w && stageArtH === h && stageArtDpr === dpr) return;
  stageArtW = w;
  stageArtH = h;
  stageArtDpr = dpr;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  stageArtScene = stageArtGeometry(state.seed, state.kind, w, h);
  // 指针路径与涟漪都是旧画幅上的坐标；留痕本身按比例保留。
  stageArtPending.length = 0;
  stageArtPointer = null;
  stageArtPulses = [];
  stageArtWake();
}
/** @param {StageArtState} state @param {{ x: number, y: number, amount: number }} p @param {number} w @param {number} h */
function stageArtStamp(state, p, w, h) {
  const n = STAGE_ART_GRID,
    radius = Math.min(110, Math.min(w, h) * 0.27),
    limit = Math.min(32, Math.min(w, h) * 0.08),
    sign = state.kind === "stars" ? -1 : 1;
  const minX = Math.max(0, Math.floor(((p.x - radius * 2) / w) * (n - 1))),
    maxX = Math.min(n - 1, Math.ceil(((p.x + radius * 2) / w) * (n - 1))),
    minY = Math.max(0, Math.floor(((p.y - radius * 2) / h) * (n - 1))),
    maxY = Math.min(n - 1, Math.ceil(((p.y + radius * 2) / h) * (n - 1)));
  for (let y = minY; y <= maxY; y++)
    for (let x = minX; x <= maxX; x++) {
      const i = y * n + x,
        ax = (x / (n - 1)) * w - p.x,
        ay = (y / (n - 1)) * h - p.y,
        d2 = ax * ax + ay * ay;
      if (d2 > radius * radius * 4) continue;
      const force = sign * p.amount * 6 * Math.exp(-d2 / (radius * radius * 0.48)),
        d = Math.sqrt(d2) + 10;
      let dx = state.dx[i] * w + (ax / d) * force,
        dy = state.dy[i] * h + (ay / d) * force;
      const len = Math.hypot(dx, dy);
      if (len > limit) {
        dx *= limit / len;
        dy *= limit / len;
      }
      state.dx[i] = dx / w;
      state.dy[i] = dy / h;
    }
}
// 快划过时，沿路径补几个采样点；慢移则轻轻留痕，避免一笔变成一串断开的坑。
/** @param {StageArtState} state @param {StageArtSegment} segment @param {number} w @param {number} h */
function stageArtTrail(state, segment, w, h) {
  const { from, to } = segment,
    dx = to.x - from.x,
    dy = to.y - from.y,
    distance = Math.hypot(dx, dy),
    step = Math.max(9, Math.min(w, h) * 0.035),
    count = Math.min(12, Math.max(1, Math.ceil(distance / step))),
    amount = Math.min(1.1, 0.28 + distance / count / 24);
  for (let i = 1; i <= count; i++) {
    stageArtStamp(state, { x: from.x + (dx * i) / count, y: from.y + (dy * i) / count, amount }, w, h);
  }
}
/** @param {number} w @param {number} h */
function stageArtWaveRadius(w, h) {
  return Math.min(420, Math.max(180, Math.hypot(w, h) * 0.65));
}
// 涟漪在共享网格上算一次，不为每根线、每颗星重复算指数；与永久形变分开，衰尽不留波。
/** @param {StageArtState} state @param {StageArtPulse[]} pulses @param {number} now @param {number} w @param {number} h */
function stageArtWaveField(state, pulses, now, w, h) {
  const dx = state.dx.slice(),
    dy = state.dy.slice(),
    n = STAGE_ART_GRID,
    radius = stageArtWaveRadius(w, h);
  for (const pulse of pulses) {
    const t = Math.max(0, (now - pulse.time) / STAGE_ART_PULSE_MS);
    if (t >= 1) continue;
    const front = t * radius,
      fade = Math.min(1, t * 12) * (1 - t),
      strength = state.kind === "echo" ? 15 : 11;
    // 波前一推一收，中心和尾部都渐隐。
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const i = y * n + x,
          ax = (x / (n - 1)) * w - pulse.x,
          ay = (y / (n - 1)) * h - pulse.y,
          distance = Math.hypot(ax, ay),
          u = (distance - front) / 25;
        if (Math.abs(u) > 3) continue;
        const force = (strength * fade * Math.exp(-(u ** 2)) * Math.cos(u * 2)) / (distance + 8);
        dx[i] += (ax * force) / w;
        dy[i] += (ay * force) / h;
      }
  }
  return { dx, dy };
}
/** @param {number} now */
function stageArtDraw(now) {
  stageArtFrame = 0;
  const state = stageArtPages.get(stageArtTab),
    scene = stageArtScene;
  if (!state || !scene || document.hidden || !stageVisible()) return;
  if (now - stageArtLast < 32) {
    stageArtWake();
    return;
  }
  stageArtLast = now;
  const w = stageArtW,
    h = stageArtH,
    n = STAGE_ART_GRID,
    canvas = /** @type {HTMLCanvasElement} */ ($("#stageNewArt")),
    ctx = canvas.getContext("2d");
  if (!ctx) return;
  for (const segment of stageArtPending.splice(0)) stageArtTrail(state, segment, w, h);
  stageArtPulses = stageArtPulses.filter(pulse => now - pulse.time < STAGE_ART_PULSE_MS);
  const field = stageArtPulses.length ? stageArtWaveField(state, stageArtPulses, now, w, h) : state,
    css = getComputedStyle(canvas),
    ink = css.getPropertyValue("--ink-2").trim() || "#73786b",
    red = css.getPropertyValue("--accent").trim() || "#9b5540";
  /** @param {number} x @param {number} y */
  const deform = (x, y) => {
    const gx = Math.max(0, Math.min(n - 1.001, (x / w) * (n - 1))),
      gy = Math.max(0, Math.min(n - 1.001, (y / h) * (n - 1))),
      ix = Math.floor(gx),
      iy = Math.floor(gy),
      tx = gx - ix,
      ty = gy - iy,
      i = iy * n + ix,
      a = (1 - tx) * (1 - ty),
      b = tx * (1 - ty),
      c = (1 - tx) * ty,
      d = tx * ty;
    x += w * (a * field.dx[i] + b * field.dx[i + 1] + c * field.dx[i + n] + d * field.dx[i + n + 1]);
    y += h * (a * field.dy[i] + b * field.dy[i + 1] + c * field.dy[i + n] + d * field.dy[i + n + 1]);
    return [x, y];
  };
  ctx.setTransform(stageArtDpr, 0, 0, stageArtDpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.lineJoin = ctx.lineCap = "round";
  for (const line of scene.lines) {
    ctx.beginPath();
    for (let i = 0; i < line.points.length; i += 2) {
      const [x, y] = deform(line.points[i], line.points[i + 1]);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
    if (line.closed) ctx.closePath();
    ctx.strokeStyle = line.red ? red : ink;
    ctx.globalAlpha = line.opacity;
    ctx.lineWidth = line.width;
    ctx.setLineDash(line.dashed ? [1.3, 5] : []);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  for (const opacity of [0.13, 0.25, 0.37, 0.49, 0.68]) {
    ctx.beginPath();
    for (const dot of scene.dots) {
      if (Math.abs(dot.opacity - opacity) > 0.001) continue;
      const [x, y] = deform(dot.x, dot.y);
      ctx.moveTo(x + dot.r, y);
      ctx.arc(x, y, dot.r, 0, STAGE_ART_TAU);
    }
    ctx.fillStyle = opacity === 0.68 ? red : ink;
    ctx.globalAlpha = opacity;
    ctx.fill();
  }
  for (const pulse of stageArtPulses) {
    const t = Math.max(0, (now - pulse.time) / STAGE_ART_PULSE_MS),
      radius = t * stageArtWaveRadius(w, h),
      fade = Math.min(1, t * 12) * (1 - t) ** 2;
    for (const offset of [0, 14]) {
      if (radius <= offset) continue;
      ctx.beginPath();
      ctx.arc(pulse.x, pulse.y, radius - offset, 0, STAGE_ART_TAU);
      ctx.strokeStyle = offset ? ink : red;
      ctx.globalAlpha = (offset ? 0.13 : 0.3) * fade;
      ctx.lineWidth = 0.7;
      ctx.stroke();
    }
  }
  // 中心留白不遮挡文字；画面合成只在重绘时做。
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "destination-out";
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.scale(Math.min(w * 0.69, 260), h * 0.35);
  const fade = ctx.createRadialGradient(0, 0, 0.12, 0, 0, 1);
  fade.addColorStop(0, "#000");
  fade.addColorStop(0.44, "rgba(0,0,0,.98)");
  fade.addColorStop(0.67, "rgba(0,0,0,.65)");
  fade.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = fade;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
  ctx.globalCompositeOperation = "source-over";
  if (stageArtPulses.length) stageArtWake();
}
function bindStageNewPage() {
  const page = $("#stageNewPage"),
    form = $("#stageNewSearch"),
    input = /** @type {HTMLInputElement} */ ($("#stageNewQuery")),
    reduced = matchMedia("(prefers-reduced-motion: reduce)");
  /** @param {MouseEvent} event */
  const point = event => {
    const rect = page.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };
  form.addEventListener("submit", event => {
    event.preventDefault();
    const id = stageArtTab;
    if (!id || id !== stage.current || work.open || stage.tabs.get(id)?.url !== "about:blank" || !input.value.trim()) return;
    stageGo(input.value, { tab: id });
  });
  input.addEventListener("input", () => {
    const state = stageArtPages.get(stageArtTab);
    if (state) state.query = input.value;
  });
  page.addEventListener("pointermove", event => {
    const e = /** @type {PointerEvent} */ (event);
    if (reduced.matches || e.pointerType === "touch" || form.contains(/** @type {Node} */ (e.target))) {
      stageArtPointer = null;
      return;
    }
    const p = point(e),
      from = stageArtPointer || p;
    if (stageArtPointer && Math.hypot(p.x - from.x, p.y - from.y) < 5) return;
    stageArtPointer = p;
    // 一帧最多积八段。极高采样率下只合并末段，保留其起点。
    if (stageArtPending.length >= 8) {
      if (stageArtPending[7].to === from) stageArtPending[7].to = p;
    } else stageArtPending.push({ from, to: p });
    stageArtWake();
  });
  page.addEventListener("pointerleave", () => {
    stageArtPointer = null;
  });
  page.addEventListener("click", event => {
    if (reduced.matches || form.contains(/** @type {Node} */ (event.target))) return;
    stageArtPulses.push({ ...point(/** @type {MouseEvent} */ (event)), time: performance.now() });
    if (stageArtPulses.length > 3) stageArtPulses.shift();
    stageArtWake();
  });
  new ResizeObserver(stageArtResize).observe(page);
  new MutationObserver(stageArtWake).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stageArtStop();
      stageArtScene = null;
    } else if (stageArtTab) {
      stageArtResize();
      stageArtWake();
    }
  });
  reduced.addEventListener("change", () => {
    if (reduced.matches) {
      stageArtStop();
      stageArtWake();
    }
  });
}
