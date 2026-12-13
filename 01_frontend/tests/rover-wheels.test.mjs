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

test("the chassis identifies the axles when perspective makes the wheelbase look shorter", () => {
  // Approximate the front-facing screenshot, then rotate the entire scene.
  const width = 160, height = 160;
  for (const angle of [0, Math.PI / 6, Math.PI / 2, -Math.PI / 4]) {
    const data = new Uint8ClampedArray(width * height * 4);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const across = (x - 80) * cos + (y - 80) * sin;
      const along = (y - 80) * cos - (x - 80) * sin;
      const tire = Math.abs(Math.abs(across) - (along < 0 ? 46 : 53)) < 9 &&
        Math.abs(Math.abs(along) - 37) < 16;
      const body = Math.abs(across) < 22 && Math.abs(along) < 48;
      data.set(tire ? [24, 24, 24, 255] : body ? [35, 85, 185, 255] : [200, 192, 160, 255],
        4 * (y * width + x));
    }
    const wheels = estimateWheelPoints({ data, width, height });
    assert.equal(wheels?.length, 4);
    for (const i of [0, 2]) {
      const dx = wheels[i].x - wheels[i + 1].x;
      const dy = wheels[i].y - wheels[i + 1].y;
      assert.ok(Math.abs(dy * cos - dx * sin) < 0.04, "each axle joins left and right tires");
    }
  }
});

test("solid near wheels in a low side view can project close to the crop center", () => {
  const centers = [[0.45, 0.21], [0.85, 0.55], [0.50, 0.72], [0.10, 0.48]];
  const wheels = estimateWheelPoints(frameWithWheels(centers));
  assert.equal(wheels?.length, 4);
  for (const [x, y] of centers) {
    assert.ok(wheels.some((p) => Math.hypot(x - p.x, y - p.y) < 0.04));
  }
});
