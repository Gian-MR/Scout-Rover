import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateWheelPoints, fitWheelGeometry } from "../../vision/rover-tracking/rover-wheels.js";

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

test("end-on tire shapes resolve the axles even with no visible chassis contrast", () => {
  // Uniform floor between the tires makes both pairs equally plausible.
  // Perspective makes the true axle nearly twice as long as the wheelbase.
  const width = 160, height = 160;
  for (const angle of [0, Math.PI / 4, Math.PI / 2, -Math.PI / 6]) {
    const data = new Uint8ClampedArray(width * height * 4).fill(220);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const across = (x - 80) * cos + (y - 80) * sin;
      const along = (y - 80) * cos - (x - 80) * sin;
      if (Math.abs(Math.abs(across) - 53) < 8 && Math.abs(Math.abs(along) - 28) < 17) {
        data.set([25, 25, 25, 255], 4 * (y * width + x));
      }
    }
    const points = estimateWheelPoints({ data, width, height });
    assert.equal(points?.length, 4);
    for (const i of [0, 2]) {
      const dx = points[i].x - points[i + 1].x, dy = points[i].y - points[i + 1].y;
      assert.ok(Math.abs(dx * cos + dy * sin) > 0.6, "each axle must span the tread separation");
    }
  }
});

test("8IGHT-T geometry nudges overhead landmarks but leaves oblique and incomplete observations alone", () => {
  const profile = { wheelbase: 0.3937, track: 0.3556, rearTrack: 0.3556 };
  const frame = { width: 800, height: 400 };
  const points = [{x: .4, y: .3}, {x: .6, y: .3}, {x: .6, y: .7}, {x: .4, y: .7}];
  const fitted = fitWheelGeometry(points, frame, profile);
  const ratio = (fitted[3].y - fitted[0].y) / (2 * (fitted[1].x - fitted[0].x));
  assert.ok(ratio > 1 && ratio < 15.5 / 14);
  assert.equal(fitWheelGeometry(points, frame, null), points);
  assert.equal(fitWheelGeometry(points, frame, {track: .35}), points);
  assert.equal(fitWheelGeometry(points, {width: 800, height: 150}, profile), points);
  assert.equal(fitWheelGeometry(null, frame, profile), null);
});
