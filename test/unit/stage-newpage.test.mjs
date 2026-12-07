import test from "node:test";
import assert from "node:assert/strict";
import { load } from "./harness.mjs";

test("笔意：疏笔、枯笔为主，偶尔落墨", () => {
  const { stageArtKind } = load(["stageArtKind"]);
  assert.deepEqual([0, 0.449, 0.45, 0.899, 0.9, 0.999].map(stageArtKind), ["sparse", "sparse", "dry", "dry", "dot", "dot"]);
});

test("笔意：种子决定构图，笔画自然避开中央搜索区域", () => {
  const { stageArtComposition } = load(["stageArtComposition"]);
  for (const kind of ["sparse", "dry", "dot"]) {
    const art = stageArtComposition(123, kind);
    assert.deepEqual(art, stageArtComposition(123, kind));
    assert.notDeepEqual(art, stageArtComposition(456, kind));
    assert.equal(art.strokes.length, kind === "sparse" ? 4 : kind === "dry" ? 3 : 1);
    for (let seed = 0; seed < 50; seed++) {
      const { strokes, dots } = stageArtComposition(seed * 7919, kind);
      for (const stroke of strokes) {
        assert.ok(stroke.points.every(p => p.every(Number.isFinite)));
        assert.ok(stroke.points.every(p => p[1] < 0.35) || stroke.points.every(p => p[1] > 0.65));
      }
      assert.ok(dots.every(dot => dot.y < 0.35 || dot.y > 0.65));
    }
  }
});

test("笔意：不同画幅的提按、偏锋与收锋均有限且可复现", () => {
  const { stageArtComposition, stageArtBrushPoints, stageArtRandom } = load([
    "stageArtComposition",
    "stageArtBrushPoints",
    "stageArtRandom"
  ]);
  for (const kind of ["sparse", "dry", "dot"]) {
    for (const [w, h] of [
      [320, 700],
      [900, 500],
      [100, 120]
    ]) {
      for (const stroke of stageArtComposition(456, kind).strokes) {
        const art = stageArtBrushPoints(stroke, w, h, stageArtRandom(123));
        assert.deepEqual(art, stageArtBrushPoints(stroke, w, h, stageArtRandom(123)));
        assert.equal(art.points.length, 181);
        assert.ok(art.points.every(p => Object.values(p).every(Number.isFinite) && p.rad >= 0));
        assert.ok(art.points[0].rad < Math.max(...art.points.map(p => p.rad)));
        assert.equal(art.points.at(-1).rad < 1e-10, true);
      }
    }
  }
});

test("笔意：飞白只作用于临时画布，每一笔独立合成", () => {
  const { stageArtPaint } = load(["stageArtPaint"]);
  const noop = () => {};
  let clears = 0,
    draws = 0,
    cuts = 0;
  const common = {
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    closePath: noop,
    fill: noop,
    arc: noop
  };
  const scratch = {
    ...common,
    canvas: {},
    clearRect: () => clears++,
    save: noop,
    restore: noop,
    clip: noop,
    stroke: () => {
      if (scratch.globalCompositeOperation === "destination-out") cuts++;
    },
    fillRect: noop,
    createRadialGradient: () => ({ addColorStop: noop })
  };
  const ctx = {
    ...common,
    clearRect: noop,
    drawImage: () => draws++
  };
  stageArtPaint(ctx, scratch, { seed: 123, kind: "sparse", query: "" }, 320, 600, "#45433b", "#a85e47");
  assert.equal(clears, 4);
  assert.equal(draws, 4);
  assert.ok(cuts > 0);
  assert.equal(ctx.globalCompositeOperation, undefined);
  assert.equal(ctx.globalAlpha, 1);
});
