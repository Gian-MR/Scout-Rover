import assert from "node:assert/strict";
import { test } from "node:test";
import { createCarTracking } from "../src/features/camera/car-tracking.js";

const first = { x: 0.774, y: 0.38, width: 0.226, height: 0.59 };
const next = { ...first, x: 0.72 };
const frame = (key) => () => ({ key, drawable: {}, width: 640, height: 360, still: false });
const click = (tracker) => tracker.select({ x: 0.85, y: 0.6 }, performance.now(), false);

async function setup(t, mask = { canSample: () => false, clear() {} }) {
  const original = globalThis.document;
  t.after(() => {
    if (original) globalThis.document = original;
    else delete globalThis.document;
  });
  const pixels = {
    drawImage() {},
    getImageData(x, y, width, height) {
      return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    },
  };
  globalThis.document = { createElement: () => ({ getContext: () => pixels }) };
  const detector = { backend: "Core ML", detect: async () => [first] };
  const tracker = createCarTracking(() => {}, {
    loadDetector: async () => detector, mask, redraw() {},
  });
  tracker.setSkeleton(false);
  await tracker.sample(frame(1), performance.now());
  const pending = Promise.withResolvers();
  detector.detect = () => pending.promise;
  return { tracker, pending };
}

test("selecting a moving car accepts the same feed's in-flight detection", async (t) => {
  const { tracker, pending } = await setup(t);
  const inference = tracker.sample(frame(2), performance.now());
  assert.equal(click(tracker), true);
  pending.resolve([next]);
  await inference;
  assert.equal(tracker.overlay.observation.state, "confirmed");
  assert.ok(tracker.overlay.observation.box.x < first.x);
});

test("capture the next mask frame during inference and submit only if the mask slot opens", async (t) => {
  const sent = [];
  let busy = true;
  const { tracker, pending } = await setup(t, {
    canCapture: true, canSample: () => !busy, clear() {},
    sample(media, box) { sent.push({ media, box }); },
  });
  click(tracker);
  const inference = tracker.sample(frame(2), performance.now());
  assert.equal(sent.length, 0);
  busy = false;
  pending.resolve([next]);
  await inference;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].media.key, 2);
  assert.equal(sent[0].box, next);
  assert.equal(sent[0].media.roverOverlay.observation.box, next);
  assert.equal(sent[0].media.position, tracker.position);
  busy = true;
  await tracker.sample(frame(3), performance.now());
  assert.equal(sent.length, 1);
});

test("releasing the car invalidates pending video samples and their masks", async (t) => {
  const { tracker, pending } = await setup(t, {
    canCapture: true, canSample: () => true, clear() {},
    sample() { assert.fail("released mask was submitted"); },
  });
  click(tracker);
  const inference = tracker.sample(frame(2), performance.now());
  assert.equal(click(tracker), true);
  pending.resolve([next]);
  await inference;
  assert.equal(tracker.overlay.observation.state, "searching");
  assert.equal(tracker.overlay.observation.box, null);
  assert.equal(tracker.position, null);
});

test("a busy detector samples only the newest waiting frame, even if playback stops", async (t) => {
  const { tracker, pending } = await setup(t);
  const inference = tracker.sample(frame(2), performance.now());
  const sampled = [];
  for (const key of [3, 4, 5]) {
    await tracker.sample(() => { sampled.push(key); return frame(key)(); }, performance.now());
  }
  pending.resolve([next]);
  await inference;
  assert.deepEqual(sampled, [5]);
});

test("a source reset drops the pending sample and its late completion", async (t) => {
  const { tracker, pending } = await setup(t);
  const inference = tracker.sample(frame(2), performance.now());
  let reused = false;
  await tracker.sample(() => { reused = true; return frame(3)(); }, performance.now());
  tracker.reset();
  pending.resolve([next]);
  await inference;
  assert.equal(reused, false);
  assert.equal(tracker.overlay.observation.candidates.length, 0);
});

test("a queued frame reuses its measured motion without capturing its pixels twice", async (t) => {
  const { tracker, pending } = await setup(t);
  click(tracker);
  const inference = tracker.sample(frame(2), performance.now());
  await tracker.sample(frame(3), performance.now());
  const measured = tracker.position;
  pending.resolve([next]);
  await inference;
  assert.equal(tracker.position, measured);
});
