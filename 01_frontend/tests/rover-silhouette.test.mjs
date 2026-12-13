import assert from "node:assert/strict";
import { test } from "node:test";
import { refineVideoMask } from "../../vision/rover-tracking/rover-silhouette.js";

const side = 256;
const at = (x, y) => y * side + x;
const crop = { x: 0, y: 0, width: 1, height: 1 };
const prompt = [0.13, 0.13, 0.87, 0.87];

function scene(floor = () => 184) {
  const data = new Uint8ClampedArray(side * side * 4);
  const mask = new Float32Array(side * side);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const body = x > 85 && x < 171 && y > 67 && y < 192;
    const tires = ((x > 40 && x < 73) || (x > 183 && x < 215)) &&
      ((y > 50 && y < 94) || (y > 160 && y < 206));
    const wing = x > 90 && x < 165 && y > 44 && y < 65;
    const shade = tires ? 26 : wing ? 235 : floor(x, y);
    const i = at(x, y);
    data.set(body ? [15, 64, 210, 255] : [shade, shade, shade, 255], i * 4);
    mask[i] = body || (tires && x < 90) || (y === 140 && x > 145) ? 1 : 0;
  }
  return { image: { data, width: side, height: side }, mask };
}

test("on a smooth light floor, restore missed tires and a light wing without tracing grout", () => {
  const { image, mask } = scene();
  const clean = refineVideoMask(mask, image, prompt, crop);
  for (const [x, y] of [[55, 72], [55, 180], [196, 72], [196, 180], [123, 120], [120, 54]]) {
    assert.equal(clean[at(x, y)], 1, 'missing foreground at ' + x + ',' + y);
  }
  for (const [x, y] of [[190, 120], [222, 140], [64, 140]]) assert.equal(clean[at(x, y)], 0);
});

test("exclude crop padding and reject a floor-sized response on a truncated detection", () => {
  const { image, mask } = scene();
  const rightEdge = { ...crop, x: 0.3 };
  for (let y = 0; y < side; y++) for (let x = 179; x < side; x++) {
    image.data.fill(0, at(x, y) * 4, at(x, y) * 4 + 3);
  }
  mask.fill(1);
  const clean = refineVideoMask(mask, image, [0.13, 0.13, 0.7, 0.87], rightEdge);
  assert.equal(clean[at(110, 115)], 1);
  assert.equal(clean[at(55, 180)], 1);
  assert.equal(clean[at(15, 118)], 0);
  assert.equal(clean[at(202, 95)], 0);
  assert.equal(clean[at(55, 123)], 0);
});

test("a missing segmentation, dark surface or textured surface keeps the original model result", () => {
  const { mask, image } = scene();
  mask.fill(0);
  assert.deepEqual(refineVideoMask(mask, image, prompt, crop), mask);
  for (const background of [() => 39, (x, y) => (x + y) % 5 < 2 ? 128 : 239]) {
    const fixture = scene(background);
    const before = fixture.mask.slice();
    assert.deepEqual(refineVideoMask(fixture.mask, fixture.image, prompt, crop), before);
  }
});

test("a tire's soft reflection should not become a second tire", () => {
  const { image, mask } = scene((x, y) => x > 42 && x < 71 && y >= 94 && y < 123 ? 64 : 184);
  const result = refineVideoMask(mask, image, prompt, crop);
  assert.equal(result[at(55, 75)], 1);
  assert.equal(result[at(55, 111)], 0);
});

test("a contrasting object that disagrees with the mask cannot replace the selection", () => {
  const { image, mask } = scene();
  mask.fill(0);
  for (let y = 116; y < 134; y++) mask.fill(1, at(44, y), at(78, y));
  assert.deepEqual(refineVideoMask(mask, image, prompt, crop), mask);
});
