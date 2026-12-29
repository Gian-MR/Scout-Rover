import assert from "node:assert/strict";
import { test } from "node:test";
import { createFrameTimeline, sameFrame, sameTimeline } from "../../shared/protocol/frame.js";
import { readVideoFrame } from "../src/features/camera/video-frame.js";

const video = { readyState: 4, videoWidth: 640, videoHeight: 360, currentTime: 7.125 };
const read = (timeline, presentedFrames, mediaTime = 7) =>
  readVideoFrame(video, timeline, { mediaTime, presentedFrames });

test("a decoded frame has one identity across consumers, including a resized mask snapshot", () => {
  const timeline = createFrameTimeline("session", "clip", () => 45);
  const frame = read(timeline, 1);
  assert.equal(frame.id.mediaMs, 7000);
  assert.equal(frame.id.arrivalMs, 45);
  assert.deepEqual(frame.id.crop, { x: 0, y: 0, width: 640, height: 360 });
  assert.ok(sameFrame(frame, readVideoFrame(video, timeline)));
  assert.ok(sameFrame(frame, { ...frame, width: 320, height: 180 }));
  assert.ok(!sameFrame(frame, read(timeline, 2)));
  assert.equal(readVideoFrame({ ...video, seeking: true }, timeline), null);
});

test("late results cannot cross a seek, loop, resize, calibration or source change", () => {
  const timeline = createFrameTimeline("session", "clip");
  const start = read(timeline, 1);
  assert.ok(sameTimeline(start, read(timeline, 2, 8)));
  const loop = read(timeline, 3);
  assert.ok(!sameTimeline(start, loop));
  timeline.reset();
  const seek = read(timeline, 3);
  assert.ok(!sameFrame(loop, seek));
  const resized = readVideoFrame({ ...video, videoWidth: 1280 }, timeline);
  assert.ok(!sameTimeline(seek, resized));
  timeline.reset("clip", 2);
  const calibrated = read(timeline, 1);
  assert.equal(calibrated.id.calibration, 2);
  assert.ok(!sameTimeline(resized, calibrated));
  timeline.reset("device");
  assert.ok(!sameTimeline(start, read(timeline, 1)));
  assert.ok(!sameTimeline(start, read(createFrameTimeline("other", "clip"), 1)));
});

test("fallback timestamps and still image keys deduplicate only inside their epoch", () => {
  const timeline = createFrameTimeline("session", "device");
  const a = readVideoFrame(video, timeline);
  assert.equal(a.id.mediaMs, 7125);
  assert.ok(sameFrame(a, readVideoFrame(video, timeline)));
  const later = readVideoFrame({ ...video, currentTime: 8 }, timeline);
  assert.ok(!sameFrame(a, later));
  const image = { width: 320, height: 200, key: 1, still: true };
  timeline.reset("images");
  const still = timeline.identify(image);
  assert.equal(still.id.mediaMs, null);
  assert.ok(sameFrame(still, timeline.identify(image)));
  timeline.reset("images");
  assert.ok(!sameFrame(still, timeline.identify(image)));
});
