import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateWheelPoints } from "../../vision/rover-tracking/rover-wheels.js";

function frameWithWheels(centers) {
  const width = 160;
  const height = 120;
  const data = new Uint8ClampedArray(width * height * 4).fill(192);
  for (const [index, [cx, cy]] of centers.entries()) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const radius = ((x - cx * width) / 11) ** 2 + ((y - cy * height) / 12) ** 2;
        if (radius > 1) continue;
        const color = index > 1 && radius < 0.45 ? [205, 195, 32, 255] : [36, 37, 38, 255];
        data.set(color, 4 * (y * width + x));
      }
    }
  }
  return { data, width, height };
}

test("wheel landmarks update when the rover reappears at a different angle", () => {
  const first = [[0.20, 0.63], [0.43, 0.19], [0.84, 0.38], [0.61, 0.84]];
  const reentry = [[0.17, 0.19], [0.80, 0.21], [0.83, 0.81], [0.20, 0.78]];
  for (const centers of [first, [], reentry]) {
    const wheels = estimateWheelPoints(frameWithWheels(centers));
    if (!centers.length) {
      assert.equal(wheels, null);
      continue;
    }
    assert.equal(wheels?.length, 4);
    for (const [x, y] of centers) {
      assert.ok(wheels.some((wheel) => Math.hypot(x - wheel.x, y - wheel.y) < 0.04));
    }
  }
});

test("a frame with only three wheel landmarks does not get an invented fourth point", () => {
  const wheels = estimateWheelPoints(frameWithWheels([[0.17, 0.19], [0.80, 0.21], [0.83, 0.81]]));
  assert.equal(wheels, null);
});

test("a foreshortened near side is kept out of the axle pairs", () => {
  const centers = [[0.12, 0.43], [0.47, 0.16], [0.89, 0.49], [0.52, 0.80]];
  const wheels = estimateWheelPoints(frameWithWheels(centers));
  assert.equal(wheels?.length, 4);
  const near = (wheel) => centers.slice(2).some(([x, y]) => Math.hypot(x - wheel.x, y - wheel.y) < 0.04);
  assert.notEqual(near(wheels[0]), near(wheels[1]));
  assert.notEqual(near(wheels[2]), near(wheels[3]));
});
