// 言 · 游目 · 笔意：真实标签仍是 about:blank，只在宿主画一张纸。
// 每页一幅，疏笔、枯笔与偶尔的落墨；无图像资源、指针形变或常驻动画。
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
  return pick < 0.45 ? "sparse" : pick < 0.9 ? "dry" : "dot";
}
/** @typedef {{ points: number[][], width: number, opacity: number, dry: number }} StageArtStroke */
/** @typedef {{ x: number, y: number, size: number, opacity: number, red: boolean }} StageArtDot */
/** @param {number} seed @param {string} kind */
function stageArtComposition(seed, kind) {
  const random = stageArtRandom(seed),
    flip = random() > 0.5,
    j = (random() - 0.5) * 0.07,
    q = 0.84 + random() * 0.36;
  /** @type {StageArtStroke[]} */
  const strokes = [];
  /** @type {StageArtDot[]} */
  const dots = [];
  /** @param {number[][]} points @param {number} width @param {number} opacity @param {number} dry */
  const stroke = (points, width, opacity, dry) => {
    strokes.push({ points: points.map(([x, y]) => [flip ? 1 - x : x, y]), width: width * q, opacity, dry });
  };
  /** @param {number} x @param {number} y @param {number} size @param {number} opacity @param {boolean} [red] */
  const dot = (x, y, size, opacity, red = false) => {
    dots.push({ x: flip ? 1 - x : x, y, size, opacity, red });
  };
  if (kind === "sparse") {
    stroke(
      [
        [1.05, 0.05 + j],
        [0.82, 0.04],
        [0.86, 0.19],
        [0.56, 0.29 + j]
      ],
      0.046,
      0.48,
      0.72
    );
    stroke(
      [
        [0.96, 0.12 + j],
        [0.86, 0.13],
        [0.84, 0.25],
        [0.76, 0.3 + j]
      ],
      0.012,
      0.41,
      0.85
    );
    stroke(
      [
        [-0.08, 0.92 + j],
        [0.19, 0.8],
        [0.42, 0.98],
        [0.63, 0.81 - j]
      ],
      0.067,
      0.59,
      0.82
    );
    stroke(
      [
        [0.02, 0.95 + j],
        [0.2, 0.89],
        [0.36, 0.94],
        [0.48, 0.88 - j]
      ],
      0.016,
      0.36,
      0.9
    );
    if (random() > 0.7) dot(0.65, 0.8 - j, 1.6, 0.67, true);
  } else if (kind === "dry") {
    stroke(
      [
        [-0.09, 0.76 + j],
        [0.23, 0.69],
        [0.32, 1.02],
        [0.76, 0.9 + j]
      ],
      0.13,
      0.47,
      1.7
    );
    stroke(
      [
        [-0.03, 0.79 + j],
        [0.25, 0.76],
        [0.33, 0.94],
        [0.64, 0.91 + j]
      ],
      0.041,
      0.51,
      1.4
    );
    stroke(
      [
        [0.96, 0.1],
        [0.79, 0.08],
        [0.73, 0.21],
        [0.65, 0.22 + j]
      ],
      0.015,
      0.27,
      1.1
    );
  } else {
    const x = 0.82 + random() * 0.08,
      y = 0.79 + random() * 0.09;
    dot(x, y, 0.018, 0.58);
    stroke(
      [
        [1.04, 0.93],
        [0.93, 0.92],
        [0.91, 0.86],
        [x, y]
      ],
      0.018,
      0.31,
      0.9
    );
    for (let i = 0; i < 8; i++) {
      const a = random() * STAGE_ART_TAU,
        rr = 0.02 + random() * 0.065;
      dot(x + Math.cos(a) * rr, y + Math.sin(a) * rr, 0.3 + random() * 1.8, 0.12 + random() * 0.26);
    }
    if (random() > 0.5) dot(0.76, 0.18 + j, 1.5, 0.58, true);
  }
  return { strokes, dots };
}
// 提按、偏锋、收锋共用一条笔势；细微边缘变化不是独立的装饰线。
/** @param {number[][]} ctrl @param {number} t */
function stageArtCubic(ctrl, t) {
  const [a, b, c, d] = ctrl,
    u = 1 - t;
  return [
    u * u * u * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t * t * t * d[0],
    u * u * u * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t * t * t * d[1]
  ];
}
/** @param {StageArtStroke} stroke @param {number} w @param {number} h @param {() => number} random */
function stageArtBrushPoints(stroke, w, h, random) {
  const ctrl = stroke.points.map(([x, y]) => [x * w, y * h]),
    width = stroke.width * Math.min(w, h),
    n = 180,
    phase = random() * STAGE_ART_TAU,
    peak = 0.18 + random() * 0.17,
    fall = 0.44 + random() * 0.35,
    lean = 0.17 + random() * 0.27;
  const points = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n,
      [x, y] = stageArtCubic(ctrl, t),
      a = stageArtCubic(ctrl, Math.max(0, t - 0.001)),
      b = stageArtCubic(ctrl, Math.min(1, t + 0.001)),
      vx = b[0] - a[0],
      vy = b[1] - a[1],
      length = Math.hypot(vx, vy) || 1,
      z = (t - peak) / fall,
      onset = Math.min(1, 0.24 + t * 17),
      release = Math.pow(1 - t, 0.68 + (0.5 + 0.5 * Math.sin(phase)) * 0.3),
      pressure = onset * release * (0.38 + 0.62 * Math.exp(-(z * z)) + 0.095 * Math.sin(t * 13 + phase) * Math.sin(t * Math.PI)),
      edge = 1 + 0.039 * Math.sin(t * 37 + phase) + 0.018 * Math.sin(t * 113 + phase * 1.7);
    points.push({ x, y, nx: -vy / length, ny: vx / length, rad: Math.max(0, width * pressure * edge * 0.5) });
  }
  return { points, lean };
}
/** @param {CanvasRenderingContext2D} ctx @param {CanvasRenderingContext2D} scratch @param {StageArtStroke} stroke @param {number} w @param {number} h @param {string} ink @param {() => number} random */
function stageArtBrush(ctx, scratch, stroke, w, h, ink, random) {
  const { points, lean } = stageArtBrushPoints(stroke, w, h, random),
    n = points.length - 1,
    { dry, opacity } = stroke;
  scratch.clearRect(0, 0, w, h);
  scratch.save();
  scratch.beginPath();
  for (const side of [1, -1]) {
    for (let j = 0; j <= n; j++) {
      const p = points[side === 1 ? j : n - j],
        offset = p.rad * (1 + side * lean) * side,
        x = p.x + p.nx * offset,
        y = p.y + p.ny * offset;
      if (side === 1 && j === 0) scratch.moveTo(x, y);
      else scratch.lineTo(x, y);
    }
  }
  scratch.closePath();
  scratch.fillStyle = ink;
  scratch.globalAlpha = opacity;
  scratch.fill();
  scratch.save();
  scratch.clip();
  // 每一笔在同一张可复用的临时画布上独立镂出飞白，不擦掉先前的笔画。
  scratch.globalCompositeOperation = "destination-out";
  scratch.strokeStyle = "#000";
  scratch.lineCap = "round";
  for (let k = 0; k < Math.floor(32 + dry * 55); k++) {
    const start = Math.floor(random() * n * 0.65),
      end = Math.min(n, start + 12 + Math.floor(random() * 100)),
      offset = (random() - 0.5) * 2.1,
      phi = random() * STAGE_ART_TAU;
    scratch.beginPath();
    for (let i = start; i <= end; i++) {
      const p = points[i],
        d = p.rad * (offset + 0.035 * Math.sin(i * 0.09 + phi) + 0.018 * Math.sin(i * 0.4 + phi)),
        x = p.x + p.nx * d,
        y = p.y + p.ny * d;
      if (i === start) scratch.moveTo(x, y);
      else scratch.lineTo(x, y);
    }
    scratch.lineWidth = 0.18 + random() * 0.75;
    scratch.globalAlpha = Math.min(1, (0.12 + random() * 0.48) * dry);
    scratch.stroke();
  }
  scratch.globalCompositeOperation = "source-over";
  for (let k = 0; k < 18; k++) {
    const p = points[Math.floor(random() * n * 0.8)],
      rr = Math.max(1, p.rad * (0.65 + random() * 0.4)),
      gradient = scratch.createRadialGradient(p.x, p.y, 0, p.x, p.y, rr);
    gradient.addColorStop(0, ink);
    gradient.addColorStop(1, "rgba(0,0,0,0)");
    scratch.globalAlpha = 0.013 + random() * 0.025;
    scratch.fillStyle = gradient;
    scratch.fillRect(p.x - rr, p.y - rr, rr * 2, rr * 2);
  }
  scratch.restore();
  scratch.fillStyle = ink;
  for (let k = 0; k < Math.floor(220 * dry); k++) {
    const p = points[Math.floor(random() * n)],
      d = p.rad * (random() > 0.5 ? 1 : -1) * (1 + random() * 0.24),
      rr = 0.1 + random() * 0.35;
    scratch.globalAlpha = opacity * (0.05 + random() * 0.19);
    scratch.beginPath();
    scratch.arc(p.x + p.nx * d, p.y + p.ny * d, rr, 0, STAGE_ART_TAU);
    scratch.fill();
  }
  scratch.restore();
  ctx.drawImage(scratch.canvas, 0, 0, w, h);
}
/** @typedef {{ seed: number, kind: string, query: string }} StageArtState */
/** @param {CanvasRenderingContext2D} ctx @param {CanvasRenderingContext2D} scratch @param {StageArtState} state @param {number} w @param {number} h @param {string} ink @param {string} red */
function stageArtPaint(ctx, scratch, state, w, h, ink, red) {
  const { strokes, dots } = stageArtComposition(state.seed, state.kind),
    random = stageArtRandom(state.seed ^ 0x6d2b79f5);
  ctx.clearRect(0, 0, w, h);
  for (const stroke of strokes) stageArtBrush(ctx, scratch, stroke, w, h, ink, random);
  for (const dot of dots) {
    const size = dot.size < 0.1 ? dot.size * Math.min(w, h) : dot.size,
      phi = random() * STAGE_ART_TAU;
    ctx.beginPath();
    for (let i = 0; i <= 30; i++) {
      const a = (i / 30) * STAGE_ART_TAU,
        rr = size * (1 + 0.12 * Math.sin(a * 3 + phi) + 0.065 * Math.sin(a * 9 + phi)),
        x = dot.x * w + rr * Math.cos(a),
        y = dot.y * h + rr * 0.69 * Math.sin(a);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
    ctx.closePath();
    ctx.globalAlpha = dot.opacity;
    ctx.fillStyle = dot.red ? red : ink;
    ctx.fill();
  }
  ctx.fillStyle = ink;
  ctx.globalAlpha = 0.025;
  ctx.beginPath();
  for (let i = 0; i < 1600; i++) {
    const x = random() * w,
      y = random() * h,
      rr = 0.12 + random() * 0.24;
    ctx.moveTo(x + rr, y);
    ctx.arc(x, y, rr, 0, STAGE_ART_TAU);
  }
  ctx.fill();
  ctx.globalAlpha = 1;
}
/** @type {Map<string, StageArtState>} */
const stageArtPages = new Map();
let stageArtTab = "",
  stageArtPaintKey = "";
// ＋ 开出来的新页接光标；认领只在这一趟的回执认出目标页后生效。
const STAGE_NEWPAGE_CLAIM_MS = 5000;
/** @typedef {{ id: string, at: number }} StageNewPageClaim */
/** @type {StageNewPageClaim | null} */
let stageArtFocusNext = null;
function stageNewPageClaimFocus() {
  return (stageArtFocusNext = { id: "", at: Date.now() });
}
/** @param {StageNewPageClaim} claim @param {string} id */
function stageNewPageClaimTarget(claim, id) {
  if (stageArtFocusNext !== claim) return;
  if (!id) {
    stageArtFocusNext = null;
    return;
  }
  claim.id = id;
  // 回执与画面谁先到都一样：页已画好就当场交光标，否则等这页画好。
  stageNewPageFocus();
}
/** @param {string} id */
function stageNewPageTakeFocus(id, now = Date.now()) {
  const claim = stageArtFocusNext;
  if (!claim) return false;
  if (now - claim.at >= STAGE_NEWPAGE_CLAIM_MS) {
    stageArtFocusNext = null;
    return false;
  }
  if (!claim.id || claim.id !== id) return false;
  stageArtFocusNext = null;
  return true;
}
function stageNewPageFocus() {
  if (stageArtTab && stageNewPageTakeFocus(stageArtTab)) /** @type {HTMLInputElement} */ ($("#stageNewQuery")).focus();
}
/** @param {string} id */
function stageNewPageSync(id) {
  for (const key of stageArtPages.keys()) if (!stage.tabs.has(key)) stageArtPages.delete(key);
  if (id === stageArtTab) {
    if (id) stageArtResize();
    return;
  }
  stageArtTab = id;
  stageArtPaintKey = "";
  $("#stageView").classList.toggle("newpage", !!id);
  $("#stageNewPage").classList.toggle("hidden", !id);
  if (!id) return;
  if (!stageArtPages.has(id)) {
    stageArtPages.set(id, { seed: Math.floor(Math.random() * 0x100000000), kind: stageArtKind(Math.random()), query: "" });
  }
  const input = /** @type {HTMLInputElement} */ ($("#stageNewQuery"));
  input.value = stageArtPages.get(id).query;
  stageArtResize();
  stageNewPageFocus();
}
function stageArtResize() {
  if (!stageArtTab || !stageVisible() || document.hidden) return;
  const canvas = /** @type {HTMLCanvasElement} */ ($("#stageNewArt")),
    state = stageArtPages.get(stageArtTab),
    w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!state || !w || !h) return;
  const dpr = Math.min(devicePixelRatio || 1, 1.5, Math.sqrt(1600000 / (w * h))),
    css = getComputedStyle(canvas),
    ink = css.getPropertyValue("--ink").trim() || "#45433b",
    red = css.getPropertyValue("--accent").trim() || "#a85e47",
    key = JSON.stringify([stageArtTab, w, h, dpr, ink, red]);
  if (stageArtPaintKey === key) return;
  canvas.width = Math.max(1, Math.round(w * dpr));
  canvas.height = Math.max(1, Math.round(h * dpr));
  const ctx = canvas.getContext("2d"),
    buffer = document.createElement("canvas");
  buffer.width = canvas.width;
  buffer.height = canvas.height;
  const scratch = buffer.getContext("2d");
  if (!ctx || !scratch) return;
  const sx = canvas.width / w,
    sy = canvas.height / h;
  ctx.setTransform(sx, 0, 0, sy, 0, 0);
  scratch.setTransform(sx, 0, 0, sy, 0, 0);
  stageArtPaint(ctx, scratch, state, w, h, ink, red);
  // 临时画布仅在这一轮重绘中复用，不随标签持有；空闲时不调度绘制。
  buffer.width = buffer.height = 0;
  stageArtPaintKey = key;
}
function bindStageNewPage() {
  const page = $("#stageNewPage"),
    form = $("#stageNewSearch"),
    input = /** @type {HTMLInputElement} */ ($("#stageNewQuery"));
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
  new ResizeObserver(stageArtResize).observe(page);
  new MutationObserver(stageArtResize).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
  document.addEventListener("visibilitychange", stageArtResize);
}
