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
