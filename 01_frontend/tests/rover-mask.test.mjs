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

test("a busy mask runner keeps only the newest snapshot and clears it on seek", async (t) => {
  const { createRoverMask } = await import("../src/features/camera/rover-mask.js");
  const original = globalThis.document;
  t.after(() => { if (original) globalThis.document = original; else delete globalThis.document; });
  globalThis.document = { createElement: () => ({
    getContext: () => ({ setTransform() {}, drawImage() {}, createImageData: () => ({ data: new Uint8Array(4) }) }),
    toBlob: (done) => done(new Blob()),
  }) };
  const first = Promise.withResolvers(), next = Promise.withResolvers();
  const ok = () => new Response(new Float32Array([0]), { headers: { "X-Mask-Width": "1", "X-Mask-Height": "1" } });
  t.mock.method(globalThis, "fetch", () => first.promise);
  const observed = [];
  const mask = createRoverMask({}, () => "clip", () => {}, { now: () => 30 }, (media) => observed.push(media.key));
  mask.setEnabled(true);
  const submit = (key) => mask.sample({ key, width: 200, height: 100 }, box, key);
  const started = submit(1);
  await submit(2);
  await submit(3);
  assert.equal(mask.depthFrame.key, 1);
  first.resolve(ok());
  await started;
  assert.equal(mask.depthFrame.key, 3);
  mask.clear();
  assert.equal(mask.depthFrame, null);
  globalThis.fetch.mock.mockImplementation(() => next.promise);
  const late = submit(4);
  await submit(5);
  mask.clear();
  next.resolve(ok());
  await late;
  assert.deepEqual(observed, [1]);
  assert.equal(mask.depthFrame, null);
});

test("a same-epoch motion estimate can prompt the next mask before YOLO finishes", async () => {
  const { motionPrompt } = await import("../src/features/camera/rover-mask.js");
  const id = { session: "run", source: "clip", epoch: 1, sequence: 1 };
  const reference = { id, box, position, time: 20, wheels: [{ x: 0.3, y: 0.4 }] };
  const frame = { id: { ...id, sequence: 2 }, position: { ...position, x: 0.2, y: 0.05 } };
  const prompt = motionPrompt(reference, frame, 80);
  assert.ok(Math.abs(prompt.box.x - 0.3) < 1e-6);
  assert.ok(Math.abs(prompt.wheels[0].y - 0.35) < 1e-6);
  assert.equal(motionPrompt(reference, frame, 170), null, "never chain predictions");
  assert.equal(motionPrompt(reference, { ...frame, id: { ...frame.id, epoch: 2 } }, 80), null);
  assert.equal(motionPrompt(reference, { ...frame, position: { ...position, origin: Symbol() } }, 80), null);
  assert.equal(motionPrompt(reference, { ...frame, position: { ...position, x: 1 } }, 80), null);
});

test("a live crop can reach the mask runner without waiting for an idle canvas encoder", async (t) => {
  const { createRoverMask } = await import("../src/features/camera/rover-mask.js");
  const original = globalThis.document;
  t.after(() => { if (original) globalThis.document = original; else delete globalThis.document; });
  globalThis.document = { createElement: () => ({
    getContext: () => ({ setTransform() {}, drawImage() {}, createImageData: () => ({ data: new Uint8Array(4) }) }),
    toDataURL(type, quality) {
      assert.equal(type, "image/jpeg");
      assert.equal(quality, 0.92);
      return "data:image/jpeg;base64,/9j/2Q==";
    },
    toBlob() { throw new Error("Busy browser"); },
  }) };
  const send = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 429 }));
  const mask = createRoverMask({}, () => "clip", () => {}, { now: () => 20 });
  mask.setEnabled(true);
  await mask.sample({ key: 1, width: 200, height: 100 }, box, 10);
  assert.equal(send.mock.callCount(), 1);
  const { body } = send.mock.calls[0].arguments[1];
  assert.equal(body.type, "image/jpeg");
  assert.deepEqual([...new Uint8Array(await body.arrayBuffer())], [255, 216, 255, 217]);
});
