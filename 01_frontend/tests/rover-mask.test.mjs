import assert from "node:assert/strict";
import { test } from "node:test";
import { liveMaskCrop } from "../src/features/camera/rover-mask.js";

const box = { x: 0.2, y: 0.25, width: 0.25, height: 0.4 };
const crop = { x: 0.15, y: 0.14, width: 0.35, height: 0.62 };
const position = { x: 0.1, y: 0.1, origin: Symbol() };
const result = { box, crop, frame: { position } };

test("a delayed silhouette follows measured motion beyond the original box", () => {
  const current = { ...position, x: 0.5, y: 0.05 };
  const moved = { ...box, x: 0.6, y: 0.2 };
  const aligned = liveMaskCrop(result, moved, current, 85);
  assert.equal(aligned.x, crop.x + 0.4);
  assert.equal(aligned.y, crop.y - 0.05);
  assert.equal(aligned.height, crop.height);
  assert.equal(result.crop.x, 0.15);
});

test("a broken motion chain, inconsistent displacement or old result cannot project a ghost", () => {
  const moved = { ...box, x: 0.65 };
  assert.equal(liveMaskCrop(result, moved, { ...position, origin: Symbol() }, 65), null);
  assert.equal(liveMaskCrop(result, box, { ...position, x: 0.6 }, 65), null);
  assert.equal(liveMaskCrop(result, box, position, 350), null);
});

test("a recent mask with no reliable motion aligns only to a nearby detection", () => {
  const aligned = liveMaskCrop(result, { ...box, x: 0.25 }, null, 85);
  assert.ok(Math.abs(aligned.x - 0.2) < 1e-6);
  assert.equal(liveMaskCrop(result, box, null, 200), null);
});

test("a blank video frame hides the old mask before a delayed detector can confirm the exit", () => {
  const image = { width: 48, height: 48, data: new Uint8ClampedArray(48 * 48 * 4) };
  const car = { ...image, data: new Uint8ClampedArray(image.data.length) };
  for (let i = 0; i < car.data.length; i += 4) {
    if ((i / 4) % 48 < 17) car.data.fill(215, i, i + 3);
  }
  const captured = { ...result, frame: { position: { ...position, image: car } } };
  const empty = { ...position, origin: Symbol(), image };
  assert.equal(liveMaskCrop(captured, box, empty, 70), null);
});

test("projection compares the visible part of a departing car without shrinking the mask", () => {
  const start = { ...box, x: 0.65 };
  const visible = { ...box, x: 0.9, width: 0.1 };
  const aligned = liveMaskCrop({ ...result, box: start }, visible, { ...position, x: 0.35 }, 120);
  assert.ok(aligned);
  assert.ok(Math.abs(aligned.x - (crop.x + 0.25)) < 1e-6);
  assert.equal(aligned.width, crop.width);
});
