import { test } from "node:test";
import assert from "node:assert/strict";
import { createProjection, scaleEvidence } from "../../vision/mapping/projection.js";

// Ground camera looking downrange. The horizon is row 100.
const imageToGround = [0.1, 0, -32, 0, 0, 10, 0, 0.01, -1];
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + " != " + b);
test("source pixels project through perspective with signed front-of-camera depth", () => {
  const p = createProjection(imageToGround);
  const ground = p.toGround({ x: 330, y: 200 });
  close(ground.x, 1);
  close(ground.y, 10);
  assert.equal(p.toGround({ x: 320, y: 100 }), null);
  assert.equal(p.toGround({ x: 320, y: 60 }), null);
  assert.equal(p.toPixel({ x: 0, y: -1 }), null);
  assert.equal(p.toPixel({ x: NaN, y: 2 }), null);
  assert.throws(() => createProjection(Array(9).fill(0)), /singular/);
});

test("round trips and tire-radius correction use the full camera projection", () => {
  // Image projection is (2X + 10, -2Y + 20 - 4Z, 1 + 0.1Z).
  const p = createProjection([0.5, 0, -5, 0, -0.5, 10, 0, 0, 1], [0, -4, 0.1]);
  const wheel = p.toPixel({ x: 2, y: 3 }, 0.5);
  close(wheel.x, 14 / 1.05);
  close(wheel.y, 12 / 1.05);
  const onGround = p.toGround(wheel, 0.5);
  close(onGround.x, 2);
  close(onGround.y, 3);
  assert.equal(createProjection(imageToGround).toGround({ x: 1, y: 200 }, 0.1), null);
  const other = createProjection(imageToGround);
  for (const x of [-20, 0, 7]) for (const y of [0.5, 1, 3, 30]) {
    const back = other.toGround(other.toPixel({ x, y }));
    close(back.x, x);
    close(back.y, y);
  }
});

test("only independently checked, consistent scale enables metric planning", () => {
  assert.equal(scaleEvidence([]).state, "unscaled");
  const hints = [{ source: "rectangle", metresPerUnit: 0.2 }];
  assert.equal(scaleEvidence(hints).state, "estimated");
  const checks = [{ units: 5, metres: 1 }, { units: 10, metres: 2.03 }];
  assert.equal(scaleEvidence(hints, checks).state, "validated");
  assert.equal(scaleEvidence(hints, checks.slice(1)).state, "estimated");
  assert.equal(scaleEvidence([...hints, { source: "depth", metresPerUnit: 0.3 }], checks).state, "lost");
  assert.equal(scaleEvidence(hints, [{ units: 5, metres: 3 }]).state, "lost");
  assert.equal(scaleEvidence([{ metresPerUnit: NaN }]).state, "lost");
});

test("four measured corners rectify the floor, while only separate distances validate the scale", async () => {
  const { calibrateGround, projectFrame } = await import("../../vision/mapping/projection.js");
  const camera = createProjection(imageToGround);
  const mark = (x, y) => camera.toPixel({ x, y });
  const corners = [[-2, 3], [2, 3], [2, 8], [-2, 8]].map(([x, y]) =>
    ({ pixel: mark(x, y), ground: { x, y } }));
  const first = { a: mark(-1, 4), b: mark(1, 4), metres: 2 };
  const second = { a: mark(0, 5), b: mark(0, 8), metres: 3 };
  assert.equal(calibrateGround(corners).scale.state, "estimated");
  const calibration = calibrateGround(corners, [first, second]);
  assert.equal(calibration.scale.state, "validated");
  const moved = projectFrame(calibration, [1, 0, -80, 0, 1, 5, 0, 0, 1]);
  const before = mark(0.9, 6.1);
  const after = moved.toGround({ x: before.x + 80, y: before.y - 5 });
  close(after.x, 0.9);
  close(after.y, 6.1);
  assert.equal(moved.toGround({ x: 200, y: 70 }), null);
  assert.equal(calibrateGround(corners, [first, { ...second, metres: 2.2 }]).scale.state, "lost");
  assert.throws(() => calibrateGround(corners, [first, { ...first, a: first.b, b: first.a }]), /independent/);
  assert.throws(() => calibrateGround(corners, [{ a: corners[0].pixel, b: corners[1].pixel, metres: 4 }]), /independent/);
  assert.throws(() => calibrateGround(corners.slice(0, 3)), /four/);
  assert.throws(() => calibrateGround(corners.map((p) => ({ ...p, pixel: { ...p.pixel, y: 2 } }))), /singular/);
  const invalid = corners.map((p, i) => ({ ...p, ground: corners[[0, 2, 1, 3][i]].ground }));
  assert.throws(() => calibrateGround(invalid), /horizon/);
});

test("the arbitrary homography multiplier does not change a rectified position", () => {
  for (const factor of [1e-12, 1e12]) {
    const matrix = createProjection(imageToGround.map((n) => factor * n));
    const world = matrix.toGround({ x: 330, y: 200 });
    close(world.x, 1);
    close(matrix.toPixel(world).y, 200);
  }
});
