import assert from "node:assert/strict";
import { test } from "node:test";
import { boxesInVideo } from "../../vision/yolo/inference/rc-car-boxes.js";
import { refineCarDetection } from "../../vision/yolo/inference/rc-car-detector.js";

const content = { left: 0, top: 140, width: 640, height: 360 };
const row = (x, y, w, h, score) =>
  [640 * x, 140 + 360 * y, 640 * (x + w), 140 + 360 * (y + h), score, 0];

test("nested predictions for the same clipped rover collapse before matching", () => {
  // Two detections on the same visible end of the car in IMG_1863.
  const outer = row(0.425, 0.812, 0.219, 0.185, 0.237);
  const inner = row(0.45, 0.831, 0.172, 0.167, 0.233);
  const result = boxesInVideo([...inner, ...outer], content);
  assert.equal(result.length, 1);
  assert.equal(result[0].confidence, 0.237);
});

test("nearby cars, interior boxes and significantly different sizes stay selectable", () => {
  const car = row(0.425, 0.812, 0.219, 0.185, 0.8);
  for (const second of [row(0.478, 0.812, 0.219, 0.185, 0.9), row(0.47, 0.9, 0.1, 0.1, 0.6)]) {
    assert.equal(boxesInVideo([...car, ...second], content).length, 2);
  }
  const interior = [...row(0.425, 0.412, 0.219, 0.185, 0.8), ...row(0.45, 0.431, 0.172, 0.167, 0.7)];
  assert.equal(boxesInVideo(interior, content).length, 2);
});

test("weak overlapping echoes from the same rover do not compete for the lock", () => {
  // IMG_1862 at 11.58 s and IMG_1863 at 8.72 s. The second box includes
  // more floor than the main prediction and barely clears the score threshold.
  const example = [
    [[0.134, 0.281, 0.528, 0.222, 0.646], [0.170, 0.296, 0.597, 0.286, 0.117]],
    [[0.359, 0.156, 0.325, 0.447, 0.410], [0.384, 0.169, 0.368, 0.545, 0.106]],
  ];
  for (const [strong, weak] of example) {
    const result = boxesInVideo([...row(...weak), ...row(...strong)], content);
    assert.equal(result.length, 1);
    assert.equal(result[0].confidence, strong[4]);
    assert.equal(boxesInVideo([...row(...strong), ...row(...weak.slice(0, 4), 0.38)], content).length, 2);
    assert.equal(boxesInVideo([...row(...strong), ...row(weak[0] + 0.1, ...weak.slice(1))], content).length, 2);
  }
});

const frame = { width: 640, height: 360 };
const focus = { x: 0.75, y: 0.25, width: 0.25, height: 0.25 };
const local = { x: 96 / 256, y: 83 / 256, width: 160 / 256, height: 90 / 256, confidence: 0.9 };
const weak = { ...focus, confidence: 0.15 };
const other = { ...focus, x: 0, confidence: 0.8 };
const crop = { getContext: () => ({ drawImage() {} }) };

test("a focused retry maps edge coordinates back to the frame and preserves other cars", async () => {
  const result = [{ ...focus, confidence: 0.9 }, other];
  assert.deepEqual(await refineCarDetection(frame, focus, [other], crop, async () => [local]), result);
  assert.deepEqual(await refineCarDetection(frame, focus, [weak, other], crop, async () => [local]), result);
});

test("a crop cannot erase a competing detection, replace a good lock or rescue an ambiguous result", async () => {
  for (const boxes of [[{ ...focus, confidence: 0.9 }], [weak, { ...weak, x: 0.7 }]]) {
    const skip = () => assert.fail("unexpected second inference");
    assert.equal(await refineCarDetection(frame, focus, boxes, crop, skip), boxes);
  }
  const initial = [weak, other];
  for (const hits of [[], [local, { ...local, x: 0.3 }], [{ ...local, confidence: 0.3 }],
    [{ ...local, x: 0, width: 0.2 }]]) {
    assert.equal(await refineCarDetection(frame, focus, initial, crop, async () => hits), initial);
  }
});

test("a departing axle cannot become the new reference for identifying a returning rover", async () => {
  const clipped = { x: 0.375, y: 0.7, width: 0.25, height: 0.3 };
  const partial = { ...clipped, y: 0.8, height: 0.2 };
  const empty = [];
  const skip = () => assert.fail("do not magnify a clipped fragment");
  assert.equal(await refineCarDetection(frame, partial, empty, crop, skip), empty);
  // The 256px crop ends at the bottom of the frame. Only 72px of a
  // 160px-wide vehicle remain, even though the close-up scores highly.
  const axle = { x: 48 / 256, y: 184 / 256, width: 160 / 256, height: 72 / 256, confidence: 0.91 };
  assert.equal(await refineCarDetection(frame, clipped, empty, crop, async () => [axle]), empty);
});

test("a confident crop of only the hood cannot shrink a whole-car lock", async () => {
  const centered = { ...focus, x: 0.375 };
  const hood = { x: 0.25, y: 0.35, width: 0.5, height: 0.25, confidence: 0.96 };
  const empty = [];
  assert.equal(await refineCarDetection(frame, centered, empty, crop, async () => [hood]), empty);
});
