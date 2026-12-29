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

// Four tires around a dark chassis, with a light wing past the top axle.
const wingBox = { x: 0.25, y: 0.25, width: 0.5, height: 0.5, confidence: 0.9 };
function wingCar(x, y, wing) {
  const u = (x - 0.25) / 0.5, v = (y - 0.25) / 0.5;
  if (wing && Math.abs(u - 0.5) < 0.16 && Math.abs(v - 0.04) < 0.05) return 245;
  if ([0.25, 0.75].some((a) => [0.24, 0.8].some((b) => Math.hypot(u - a, v - b) < 0.09))) return 15;
  return Math.abs(u - 0.5) < 0.1 && v > 0.2 && v < 0.84 ? 60 : 150;
}

async function setupWing(t, still = false) {
  const original = globalThis.document;
  t.after(() => {
    if (original) globalThis.document = original;
    else delete globalThis.document;
  });
  const view = { wing: true };
  globalThis.document = { createElement() {
    const canvas = {};
    let area = [0, 0, 1, 1];
    canvas.getContext = () => ({
      drawImage(image, x, y, w, h, ...target) {
        area = target.length ? [x / image.width, y / image.height, w / image.width, h / image.height] : [0, 0, 1, 1];
      },
      getImageData(_x, _y, width, height) {
        const data = new Uint8ClampedArray(width * height * 4).fill(255);
        for (let i = 0; i < width * height; i++) {
          const x = area[0] + (i % width + 0.5) / width * area[2];
          const y = area[1] + (Math.floor(i / width) + 0.5) / height * area[3];
          data.fill(wingCar(x, y, view.wing), 4 * i, 4 * i + 3);
        }
        return { width, height, data };
      },
    });
    return canvas;
  } };
  let now = 1000;
  const tracker = createCarTracking(() => {}, {
    loadDetector: async () => ({ backend: "Core ML", detect: async () => [{ ...wingBox }] }),
    mask: { canSample: () => false, clear() {} }, redraw() {}, clock: { now: () => now },
  });
  let key = 0;
  const sample = async (time) => {
    now = time;
    const media = { key: ++key, drawable: { width: 640, height: 640 }, width: 640, height: 640, still };
    await tracker.sample(() => media, now, still);
  };
  await sample(now);
  tracker.select({ x: 0.5, y: 0.5 }, now, still);
  return { tracker, view, sample };
}
const profile = { name: "Car", track: 0.3, wheelbase: 0.34 };

test("changing the profile keeps a confirmed video heading without extending its memory", async (t) => {
  const { tracker, view, sample } = await setupWing(t);
  await sample(1050);
  await sample(1100);
  const { front } = tracker.overlay.heading;
  assert.notEqual(front, null);
  tracker.setProfile(profile);
  assert.equal(tracker.overlay.heading.front, front);
  view.wing = false;
  await sample(1400);
  tracker.setProfile(null);
  assert.deepEqual(tracker.overlay.heading, { front, measured: null, source: "memory" });
  await sample(1601);
  assert.equal(tracker.overlay.heading, null);
});

test("changing the profile cannot confirm a single wing observation in video", async (t) => {
  const { tracker, sample } = await setupWing(t);
  assert.equal(tracker.overlay.heading.front, null);
  for (const next of [profile, null, profile]) {
    tracker.setProfile(next);
    assert.equal(tracker.overlay.heading.front, null);
  }
  await sample(1050);
  assert.notEqual(tracker.overlay.heading.front, null);
});

test("changing the profile keeps a photo's single-frame heading", async (t) => {
  const { tracker } = await setupWing(t, true);
  const { heading } = tracker.overlay;
  assert.notEqual(heading.front, null);
  tracker.setProfile(profile);
  assert.deepEqual(tracker.overlay.heading, heading);
});

test("a click where two padded boxes overlap locks the car it is closest to", async (t) => {
  const { tracker, pending } = await setup(t);
  const neighbor = { ...first, x: 0.6 };
  pending.resolve([first, neighbor]);
  await tracker.sample(frame(2), performance.now());
  assert.equal(tracker.select({ x: 0.78, y: 0.66 }, performance.now(), false), true);
  assert.equal(tracker.overlay.observation.box.x, neighbor.x);
});

test("a click on a car whose displayed box is behind selects it when the current frame is measured", async (t) => {
  const { tracker, pending } = await setup(t);
  const inference = tracker.sample(frame(2), performance.now());
  assert.equal(tracker.select({ x: 0.74, y: 0.6 }, performance.now(), false), false);
  pending.resolve([next]);
  await inference;
  assert.equal(tracker.overlay.observation.state, "confirmed");
  assert.equal(tracker.overlay.observation.box.x, next.x);
});

test("a click on the background neither locks a car later nor releases the locked one", async (t) => {
  const { tracker, pending } = await setup(t);
  let inference = tracker.sample(frame(2), performance.now());
  tracker.select({ x: 0.1, y: 0.1 }, performance.now(), false);
  pending.resolve([next]);
  await inference;
  await tracker.sample(frame(3), performance.now());
  await tracker.sample(frame(4), performance.now());
  assert.equal(tracker.overlay.observation.state, "searching");
  click(tracker);
  inference = tracker.sample(frame(5), performance.now());
  tracker.select({ x: 0.71, y: 0.6 }, performance.now(), false);
  await inference;
  assert.equal(tracker.overlay.observation.state, "confirmed");
});
