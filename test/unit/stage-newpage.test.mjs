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
