import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createRoverMotion, estimateTranslation, motionBetween, registerSilhouette, resemblesRover, trackWheelPoints,
} from "../../vision/rover-tracking/rover-motion.js";

function scene(w, h, dx, dy, color = [240, 230, 15]) {
  const data = new Uint8ClampedArray(w * h * 4).fill(192);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x - dx, v = y - dy;
    if (u < 30 || u >= 90 || v < 30 || v >= 80) continue;
    const tire = (u < 43 || u >= 77) && (v < 44 || v >= 66);
    const body = u >= 46 && u < 74;
    if (tire || body) {
      const rgb = tire || v < 44 ? [30, 28, 26] : color;
      data.set(rgb, (y * w + x) * 4);
    }
  }
  return { data, width: w, height: h };
}

const region = (w, h, dx = 0, dy = 0) =>
  ({ x: (30 + dx) / w, y: (30 + dy) / h, width: 60 / w, height: 50 / h });

test("image registration measures motion in normalized video coordinates in both orientations", () => {
  for (const [w, h] of [[240, 135], [135, 240]]) {
    for (const [dx, dy] of [[0, 0], [-17, 13], [9, -11], [23, 10]]) {
      const shift = estimateTranslation(scene(w, h, 0, 0), scene(w, h, dx, dy), region(w, h));
      assert.ok(shift, "textured foreground matched");
      assert.ok(Math.abs(w * shift.x - dx) <= 1);
      assert.ok(Math.abs(h * shift.y - dy) <= 1);
    }
  }
});

test("a blank frame, untextured template or resolution change provides no motion evidence", () => {
  const good = scene(240, 135, 0, 0);
  const blank = scene(240, 135, 300, 300);
  const box = region(240, 135);
  assert.equal(estimateTranslation(good, blank, box), null);
  assert.equal(estimateTranslation(blank, blank, box), null);
  assert.equal(estimateTranslation(good, scene(135, 240, 0, 0), box), null);
});

test("re-entry checks foreground color and layout independent of position", () => {
  const good = scene(240, 135, 0, 0);
  const box = region(240, 135);
  const displaced = region(240, 135, 90, 10);
  assert.ok(resemblesRover(good, box, scene(240, 135, 90, 10), displaced));
  assert.ok(!resemblesRover(good, box, scene(240, 135, 90, 10, [0, 40, 245]), displaced));
  assert.ok(!resemblesRover(good, box, good, displaced));
});

test("motion offsets follow the captured frame and break on a scene change or reset", () => {
  const motion = createRoverMotion();
  const box = region(240, 135);
  const start = motion.capture(scene(240, 135, 0, 0), box, 0);
  motion.confirm(start, box);
  const next = motion.capture(scene(240, 135, 10, -6), box, 33);
  const latest = motion.capture(scene(240, 135, 18, -12), region(240, 135, 10, -6), 66);
  const projected = motion.evidence(next).tracked;
  assert.ok(Math.abs(projected.x * 240 - 40) <= 1);
  assert.equal(projected.confidence, undefined);
  assert.ok(Math.abs(motionBetween(start.position, latest.position).x * 240 - 18) <= 2);
  const absent = motion.capture(scene(240, 135, 300, 0), box, 99);
  assert.equal(motionBetween(start.position, absent.position), null);
  assert.equal(motion.evidence(absent).tracked, null);
  const returned = motion.capture(scene(240, 135, 90, 10), null, 430);
  assert.equal(motion.evidence(returned).resembles(region(240, 135, 90, 10)), true);
  motion.reset();
  assert.equal(motion.position, null);
  assert.equal(motion.evidence(returned).resembles, undefined);
});

test("register a delayed silhouette to the car after a turn and a change of scale", () => {
  const { width, height } = { width: 240, height: 135 };
  const base = scene(width, height, 0, 0);
  const current = scene(width, height, 300, 0);
  const angle = 0.24, scale = 1.08, dx = 38, dy = 17;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = x - 60 - dx;
    const v = y - 55 - dy;
    const sx = Math.round(60 + (cos * u + sin * v) / scale);
    const sy = Math.round(55 + (cos * v - sin * u) / scale);
    if (sx < 0 || sx >= width || sy < 0 || sy >= height) continue;
    const index = 4 * (sy * width + sx);
    current.data.set(base.data.subarray(index, index + 4), (y * width + x) * 4);
  }
  const fit = registerSilhouette(base, current, region(width, height), { x: 36 / width, y: 20 / height });
  assert.ok(Math.abs(fit.angle - angle) < 0.055);
  assert.ok(Math.abs(fit.scale - scale) < 0.045);
  assert.ok(Math.abs(fit.x * width - dx) < 1.5);
  assert.ok(Math.abs(fit.y * height - dy) < 1.5);
});

test("a car moving past a frame edge can still be matched by its visible interior", () => {
  for (const [w, h, dx, dy, x, y] of [
    [160, 120, 70, 0, 12, 0], [160, 120, -30, 0, -12, 0],
    [120, 160, 0, 80, 0, 12], [120, 160, 0, -30, 0, -12],
  ]) {
    const from = scene(w, h, dx, dy);
    const to = scene(w, h, dx + x, dy + y);
    const shift = estimateTranslation(from, to, region(w, h, dx, dy));
    assert.ok(shift);
    assert.ok(Math.abs(shift.x * w - x) <= 1);
    assert.ok(Math.abs(shift.y * h - y) <= 1);
  }
});

test("only matching motion on all four tires can bridge a brief lost or distorted wheel fit", () => {
  const width = 240, height = 135;
  const position = (dx, dy) => ({
    origin: 1, image: scene(width, height, dx, dy), x: dx / width, y: dy / height,
  });
  const points = [[36, 37], [83, 37], [83, 73], [36, 73]].map(([x, y]) => ({ x: x / width, y: y / height }));
  const reference = { points, time: 0, position: position(0, 0) };
  const sample = { time: 100, position: position(3, 2) };
  const box = region(width, height, 3, 2);
  const expected = points.map(({ x, y }) => ({ x: x + 3 / width, y: y + 2 / height }));
  const wrong = [{ x: 0.8, y: 0.15 }, ...expected.slice(1)];
  assert.deepEqual(trackWheelPoints(reference, sample, box, null), expected);
  assert.deepEqual(trackWheelPoints(reference, sample, box, wrong), expected);
  assert.equal(trackWheelPoints(reference, sample, box, expected), null);
  assert.equal(trackWheelPoints(reference, { ...sample, time: 201 }, box, null), null);
  const broken = { ...sample, position: { ...sample.position, origin: 2 } };
  assert.equal(trackWheelPoints(reference, broken, box, null), null);
  // Removing one tire breaks the match even when body motion still agrees.
  for (let y = 30; y < 50; y++) {
    sample.position.image.data.fill(192, 4 * (y * width + 30), 4 * (y * width + 47));
  }
  assert.equal(trackWheelPoints(reference, sample, box, null), null);
});
