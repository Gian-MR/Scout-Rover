import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoverOverlaySmoother } from "../../vision/rover-tracking/rover-overlay.js";

const rover = { x: 0.25, y: 0.25, width: 0.3, height: 0.2, confidence: 0.8 };
const wheels = [
  { x: 0.29, y: 0.28 }, { x: 0.51, y: 0.28 },
  { x: 0.51, y: 0.42 }, { x: 0.29, y: 0.42 },
];
const candidate = (...boxes) => ({ state: "searching", box: null, candidates: boxes });
const tracked = (box) => ({ state: "confirmed", box, candidates: [] });
const moveWheels = (by) => wheels.map(({ x, y }) => ({ x: x + by, y }));

test("small box and wheel shifts are damped together without mutating detections", () => {
  const smooth = createRoverOverlaySmoother();
  smooth.update(candidate(rover), wheels);
  const shifted = { ...rover, x: rover.x + 0.01, confidence: 0.92 };
  const raw = candidate(shifted);
  const shiftedWheels = moveWheels(0.01);
  shiftedWheels[0].y += 0.005;
  const result = smooth.update(raw, shiftedWheels);
  const displayed = result.observation.candidates[0];
  assert.ok(displayed.x > rover.x && displayed.x < shifted.x);
  assert.ok(Math.abs(result.wheels[0].x - displayed.x - (wheels[0].x - rover.x)) < 1e-9);
  assert.ok(result.wheels[0].y > wheels[0].y && result.wheels[0].y < shiftedWheels[0].y);
  assert.equal(displayed.confidence, shifted.confidence);
  assert.equal(raw.candidates[0], shifted);
});

test("fast movement catches up in one sample and a replacement box starts fresh", () => {
  const smooth = createRoverOverlaySmoother();
  smooth.update(tracked(rover), wheels);
  const fast = { ...rover, x: 0.36 };
  const result = smooth.update(tracked(fast), moveWheels(0.11));
  assert.deepEqual(result.observation.box, fast);
  assert.ok(Math.abs(result.wheels[0].x - (wheels[0].x + 0.11)) < 1e-9);
  const replacement = { ...rover, x: 0.65 };
  assert.equal(smooth.update(tracked(replacement), null).observation.box, replacement);
});

test("cyclic wheel reordering keeps the skeleton aligned and missing wheels disappear", () => {
  const smooth = createRoverOverlaySmoother();
  smooth.update(tracked(rover), wheels);
  const rotated = [...wheels.slice(1), wheels[0]];
  const points = smooth.update(tracked(rover), rotated).wheels;
  points.forEach(({ x, y }, index) => {
    assert.ok(Math.hypot(x - wheels[index].x, y - wheels[index].y) < 1e-9);
  });
  assert.equal(smooth.update(tracked(rover), null).wheels, null);
});

test("ambiguity, tracking loss and explicit reset clear smoothing history", () => {
  const smooth = createRoverOverlaySmoother();
  const nearby = { ...rover, x: 0.26 };
  const other = { ...rover, x: 0.65 };
  smooth.update(candidate(rover), wheels);
  const ambiguous = candidate(nearby, other);
  assert.equal(smooth.update(ambiguous, null).observation, ambiguous);
  assert.equal(smooth.update(candidate(nearby), null).observation.candidates[0], nearby);
  smooth.update(tracked(rover), wheels);
  const lost = { ...candidate(nearby), state: "lost" };
  assert.equal(smooth.update(lost, null).observation.candidates[0], nearby);
  smooth.reset();
  assert.equal(smooth.update(candidate(rover), null).observation.candidates[0], rover);
});

test("measured motion moves the smoothing baseline with the car", () => {
  const smooth = createRoverOverlaySmoother();
  smooth.update(tracked(rover), wheels);
  const shifted = { ...rover, x: rover.x + 0.03 };
  const result = smooth.update(tracked(shifted), moveWheels(0.03), { x: 0.03, y: 0 });
  assert.equal(result.observation.box.x, shifted.x);
  assert.ok(Math.abs(result.wheels[0].x - wheels[0].x - 0.03) < 1e-9);
});

test("the clipped side stays on the border as the visible part of the car grows", () => {
  const smooth = createRoverOverlaySmoother();
  const sliver = { ...rover, x: 0.90, width: 0.10 };
  const returning = { ...rover, x: 0.85, width: 0.15 };
  smooth.update(tracked(sliver), null);
  const { observation } = smooth.update(tracked(returning), null, { x: -0.05, y: 0 });
  assert.equal(observation.box.x + observation.box.width, 1);
  assert.ok(Math.abs(observation.box.width - returning.width) < 1e-6);
});

test("a persistent change of axle pairing corrects the skeleton without moving the wheel dots", () => {
  const smooth = createRoverOverlaySmoother();
  const sideways = [...wheels.slice(1), wheels[0]];
  smooth.update(candidate(rover), sideways);
  const axleIsHorizontal = (points) => Math.abs(points[0].y - points[1].y) < 1e-6;
  const update = (points) => smooth.update(candidate(rover), points).wheels;
  assert.equal(axleIsHorizontal(update(wheels)), false);
  assert.equal(axleIsHorizontal(update(sideways)), false);
  assert.equal(axleIsHorizontal(update(wheels)), false);
  const fixed = update([...wheels.slice(2), ...wheels.slice(0, 2)]);
  assert.equal(axleIsHorizontal(fixed), true);
  assert.equal(axleIsHorizontal(update(wheels)), true);
  for (const { x, y } of fixed) {
    assert.ok(wheels.some((p) => Math.hypot(x - p.x, y - p.y) < 1e-6));
  }
});
