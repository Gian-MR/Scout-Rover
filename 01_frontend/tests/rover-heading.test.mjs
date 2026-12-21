import assert from "node:assert/strict";
import { test } from "node:test";
import { alignHeading, createHeadingTracker, estimateFront } from "../../vision/rover-tracking/rover-heading.js";

const frame = { width: 360, height: 640 };
function wheels(degrees = 0, x = 0.5, y = 0.5) {
  const radians = degrees * Math.PI / 180;
  const cos = Math.cos(radians), sin = Math.sin(radians);
  return [[-42, -65], [42, -65], [42, 65], [-42, 65]].map(([u, v]) => ({
    x: x + (u * cos - v * sin) / frame.width,
    y: y + (u * sin + v * cos) / frame.height,
  }));
}
const swap = ([a, b, c, d]) => [c, d, a, b];

function scene({ angle = 0, value = 20, halfWidth = 30, distance = 94, halfDepth = 9, both = false, clipped = false } = {}) {
  const width = 300, height = 300;
  const data = new Uint8ClampedArray(width * height * 4).fill(150);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const u = (x - 150) * cos + (y - 150) * sin;
    const v = (y - 150) * cos - (x - 150) * sin;
    const i = 4 * (y * width + x);
    if (Math.abs(u) <= halfWidth && Math.abs((both ? Math.abs(v) : -v) - distance) <= halfDepth) {
      data.fill(value, i, i + 3);
    }
    if (clipped && v < -81) data[i + 3] = 0;
  }
  const points = [[-50, -56], [50, -56], [50, 56], [-50, 56]].map(([u, v]) => ({
    x: 150 + u * cos - v * sin, y: 150 + u * sin + v * cos,
  }));
  return { image: { width, height, data }, points };
}

test("both dark and light panels identify the opposite end across camera rotations", () => {
  for (const angle of [0, Math.PI / 2, 2.45, -0.7]) for (const value of [20, 245]) {
    const { image, points } = scene({ angle, value });
    assert.equal(estimateFront(image, points), 1);
    assert.equal(estimateFront(image, swap(points)), 0);
  }
});

test("a broad hood marking inside the wheelbase cannot establish a rear wing", () => {
  const { image, points } = scene({ distance: 34, halfDepth: 14 });
  assert.equal(estimateFront(image, points), null);
});

test("rejects a floor stripe, equal ends, clipped panel, little contrast and tiny axles", () => {
  for (const options of [{ halfWidth: 120 }, { both: true }, { clipped: true }, { value: 145 }]) {
    const { image, points } = scene(options);
    assert.equal(estimateFront(image, points), null);
  }
  const { image, points } = scene();
  assert.equal(estimateFront(image, points.map(({ x, y }) => ({ x: x / 8, y: y / 8 }))), null);
});

test("a stalled detector loses the arrow even before the next observation", () => {
  const memory = createHeadingTracker();
  memory.update(wheels(), frame, 1, 0);
  memory.update(wheels(), frame, 1, 50);
  assert.equal(memory.expire(550), false);
  assert.equal(memory.expire(551), true);
  assert.equal(memory.update(wheels(), frame, 1, 600).front, null);
});

test("only independent observations confirm, and reversed wheel order preserves the front", () => {
  const memory = createHeadingTracker();
  assert.equal(memory.update(wheels(), frame, 0, 0).front, null);
  assert.equal(memory.update(wheels(), frame, 0, 0).front, null);
  assert.equal(memory.update(swap(wheels()), frame, 1, 40).front, 1);
  const moved = memory.update(wheels(0, 0.8, 0.65), frame, null, 80);
  assert.deepEqual(moved, { front: 0, measured: null, source: "memory" });
  assert.equal(memory.update(wheels(0, 0.5, 0.4), frame, null, 100).front, 0);
});

test("a continuous half turn follows the axle and expires from the last wing observation", () => {
  const memory = createHeadingTracker();
  memory.update(wheels(), frame, 0, 0);
  memory.update(wheels(), frame, 0, 50);
  for (let i = 1; i <= 6; i++) {
    assert.equal(memory.update(wheels(30 * i), frame, null, 50 + i * 75).front, 0);
  }
  assert.equal(memory.update(wheels(180), frame, null, 551), null);
});

test("uncertain orientation, loss of identity and seeks do not leak a remembered arrow", () => {
  const memory = createHeadingTracker();
  function confirm() {
    memory.update(wheels(), frame, 1, 100);
    assert.equal(memory.update(wheels(), frame, 1, 150).front, 1);
  }
  confirm();
  assert.equal(memory.update(null, frame, null, 200), null);
  assert.equal(memory.update(wheels(90), frame, null, 230), null);
  assert.equal(memory.update(wheels(), frame, null, 250), null);
  confirm();
  assert.equal(memory.update(wheels(), frame, null, 80), null);
  confirm();
  memory.reset();
  assert.equal(memory.update(wheels(), frame, null, 200), null);
  confirm();
  assert.equal(memory.update(wheels(), frame, null), null);
  assert.equal(memory.update(wheels(), frame, 0).front, 0);
  assert.equal(memory.update(wheels(), frame, null, 300), null);
});

test("one conflicting view hides an arrow and consistent evidence corrects it", () => {
  const memory = createHeadingTracker();
  memory.update(wheels(), frame, 0, 0);
  memory.update(wheels(), frame, 0, 40);
  assert.equal(memory.update(wheels(), frame, 1, 80).front, null);
  assert.equal(memory.update(wheels(), frame, 1, 120).front, 1);
  assert.equal(memory.update(wheels(), frame, null, 160).front, 1);
});

test("overlay reordering switches the displayed end and suppresses a sideways arrow", () => {
  const heading = { front: 0, measured: null, source: "memory" };
  const points = wheels(33);
  const mapped = alignHeading(heading, points, swap(points), frame);
  assert.deepEqual(mapped, { ...heading, front: 1 });
  assert.equal(alignHeading(heading, points, [...points.slice(1), points[0]], frame), null);
  assert.equal(alignHeading(heading, points, null, frame), null);
});

test("a still retry needs two consistent wing fits along the original axle direction", async () => {
  const { agreeStillFront } = await import("../../vision/rover-tracking/rover-heading.js");
  const fit = (degrees, front) => ({ points: wheels(degrees), front });
  assert.equal(agreeStillFront(wheels(), [fit(3, 0), fit(178, 1)], frame), 0);
  assert.equal(agreeStillFront(wheels(), [fit(3, 0)], frame), null);
  assert.equal(agreeStillFront(wheels(), [fit(3, 0), fit(-4, 0), fit(180, 0)], frame), null);
  assert.equal(agreeStillFront(wheels(), [fit(88, 0), fit(89, 0)], frame), null);
  assert.equal(agreeStillFront(wheels(), [fit(5, 0), fit(179, null)], frame), null);
  assert.equal(agreeStillFront(null, [fit(0, 0), fit(0, 0)], frame), null);
});
