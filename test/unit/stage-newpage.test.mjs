import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("万象：四个系列、种子可复现，窄页与宽页的坐标均有效", () => {
  const { stageArtGeometry, stageArtKind } = load(["stageArtGeometry", "stageArtKind"]);
  assert.deepEqual([0, 0.3, 0.6, 0.8].map(stageArtKind), ["mountain", "flow", "stars", "echo"]);
  for (const kind of ["mountain", "flow", "stars", "echo"]) {
    for (const width of [320, 960]) {
      const art = stageArtGeometry(123, kind, width, 600);
      assert.deepEqual(art, stageArtGeometry(123, kind, width, 600));
      assert.notDeepEqual(art, stageArtGeometry(456, kind, width, 600));
      assert.ok(art.lines.length > 0);
      assert.ok(art.lines.every(line => line.points.every(Number.isFinite)));
      if (kind === "stars") assert.ok(art.dots.length >= 3200 && art.dots.length < 4000);
    }
  }
});

test("万象：局部形变累积且有界", () => {
  const { stageArtStamp, STAGE_ART_GRID } = load(["stageArtStamp", "STAGE_ART_GRID"]);
  const state = {
    kind: "mountain",
    dx: new Float32Array(STAGE_ART_GRID ** 2),
    dy: new Float32Array(STAGE_ART_GRID ** 2)
  };
  for (let i = 0; i < 100; i++) stageArtStamp(state, { x: 200, y: 300, amount: 1.4 }, 400, 600);
  assert.ok(state.dx.some(x => x !== 0));
  assert.ok(state.dx.every((x, i) => Math.hypot(x * 400, state.dy[i] * 600) <= 32.001));
});

test("万象：快速划过的中段也留下形变，涟漪不改写留痕", () => {
  const { stageArtTrail, stageArtWaveField, STAGE_ART_GRID } = load(["stageArtTrail", "stageArtWaveField", "STAGE_ART_GRID"]);
  const state = {
    kind: "mountain",
    dx: new Float32Array(STAGE_ART_GRID ** 2),
    dy: new Float32Array(STAGE_ART_GRID ** 2)
  };
  stageArtTrail(state, { from: { x: 60, y: 300 }, to: { x: 340, y: 300 } }, 400, 600);
  const mid = 12 * STAGE_ART_GRID + 12;
  assert.ok(state.dx[mid + STAGE_ART_GRID] !== 0 || state.dy[mid + STAGE_ART_GRID] !== 0);
  const before = state.dx.slice(),
    pulses = [
      { x: 80, y: 250, time: 100 },
      { x: 280, y: 350, time: 200 }
    ];
  const wave = stageArtWaveField(state, pulses, 420, 400, 600);
  assert.notDeepEqual(wave.dx, before);
  assert.deepEqual(state.dx, before);
  assert.deepEqual(stageArtWaveField(state, pulses, 1200, 400, 600).dx, before);
});

test("万象：样条权重归一，跨网格边界切线与曲率连续", () => {
  const { stageArtStencil, stageArtSample, STAGE_ART_GRID } = load(["stageArtStencil", "stageArtSample", "STAGE_ART_GRID"]);
  const n = STAGE_ART_GRID,
    field = {
      dx: Float32Array.from({ length: n * n }, (_, i) => Math.sin(i * 0.71) * 0.03),
      dy: Float32Array.from({ length: n * n }, (_, i) => Math.cos(i * 0.39) * 0.02)
    };
  const w = 480,
    h = 600,
    x = (10 * w) / (n - 1),
    y = 223,
    eps = 0.08;
  const stencil = stageArtStencil([x - 2 * eps, y, x - eps, y, x, y, x + eps, y, x + 2 * eps, y], w, h);
  for (let i = 0; i < 5; i++) {
    const sum = stencil.weights.slice(i * 16, i * 16 + 16).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-6);
  }
  for (let axis = 0; axis < 2; axis++) {
    const v = Array.from({ length: 5 }, (_, i) => stageArtSample(field, stencil, i)[axis]);
    const left = (v[2] - v[1]) / eps,
      right = (v[3] - v[2]) / eps,
      left2 = (v[2] - 2 * v[1] + v[0]) / eps ** 2,
      right2 = (v[4] - 2 * v[3] + v[2]) / eps ** 2;
    assert.ok(Math.abs(left - right) < 0.0001);
    assert.ok(Math.abs(left2 - right2) < 0.0001);
  }
});

test("万象：流形、回响在不同画幅覆盖两轴，种子产生不同构图", () => {
  const { stageArtGeometry } = load(["stageArtGeometry"]);
  for (const kind of ["flow", "echo"]) {
    for (const [w, h] of [
      [320, 700],
      [900, 500],
      [500, 900]
    ]) {
      for (const seed of [1, 22, 123, 456, 789]) {
        const { lines } = stageArtGeometry(seed, kind, w, h);
        const x = lines.flatMap(line => line.points.filter((_, i) => i % 2 === 0)),
          y = lines.flatMap(line => line.points.filter((_, i) => i % 2 === 1));
        assert.ok(Math.max(...x) - Math.min(...x) >= w * 0.95);
        assert.ok(Math.max(...y) - Math.min(...y) >= h * 0.95);
      }
    }
  }
});

test("万象：贝塞尔描线保持闭合且开放曲线不被误闭合", () => {
  const { stageArtTrace } = load(["stageArtTrace"]);
  const calls = [],
    ctx = {
      beginPath: () => calls.push("begin"),
      moveTo: (...p) => calls.push(p),
      quadraticCurveTo: (...p) => calls.push(p),
      closePath: () => calls.push("close")
    },
    points = [
      [0, 0],
      [10, 20],
      [30, 0]
    ];
  stageArtTrace(ctx, points, true);
  assert.deepEqual(calls[1], [15, 0]);
  assert.deepEqual(calls.at(-2), [30, 0, 15, 0]);
  assert.equal(calls.at(-1), "close");
  calls.length = 0;
  stageArtTrace(ctx, points, false);
  assert.deepEqual(calls[1], [0, 0]);
  assert.deepEqual(calls.at(-1), [30, 0, 30, 0]);
});
