import assert from "node:assert/strict";
import { test } from "node:test";
import { createReplaySelection } from "../../vision/rover-tracking/replay-selection.js";

const left = { x: 0, y: 0, width: 0.5, height: 1, confidence: 0.9 };
const right = { ...left, x: 0.5 };
const gold = [230, 205, 20];
const blue = [30, 50, 190];

function scene(a, b) {
  const data = new Uint8ClampedArray(40 * 20 * 4);
  for (let y = 0; y < 20; y++) {
    for (let x = 0; x < 40; x++) {
      const color = y < 8 ? (x < 20 ? a : b) : [32, 32, 32];
      data.set([...color, 255], (y * 40 + x) * 4);
    }
  }
  return { width: 40, height: 20, data };
}

test("a seek uses the recorded position at the destination, even after a later move", () => {
  const image = scene(gold, gold);
  const selected = createReplaySelection(image, left, 1000);
  selected.remember(image, right, 5000);
  assert.equal(selected.match(image, [right, left], 1010), left);
  assert.equal(selected.match(image, [left, right], 4980), right);
  assert.equal(selected.match(image, [right], 1000), null);
  assert.equal(selected.match(image, [left, right], 3000), null);
});

test("a jump into unseen footage requires a single matching rover and tolerates a missing frame", () => {
  const selected = createReplaySelection(scene(gold, blue), left, 500);
  const moved = scene(blue, gold);
  assert.equal(selected.match(moved, [], 2500), null);
  assert.equal(selected.match(moved, [left], 2600), null);
  assert.equal(selected.match(moved, [left, right], 2700), right);
  assert.equal(selected.match(moved, [left], 510), null);
});
