import assert from "node:assert/strict";
import { test } from "node:test";
import { createFrameTimeline } from "../../shared/protocol/frame.js";
import { createRecorder, replayFrames, sessionReport, readSession } from "../src/features/session/recorder.js";

function setup(options) {
  let time = 0;
  const now = () => time;
  const timeline = createFrameTimeline("demo", "clip", now);
  const recorder = createRecorder({ ...options, now });
  recorder.start(options);
  function capture(arrival, key, presentedFrames) {
    time = arrival;
    const frame = timeline.identify({ width: 640, height: 360, key }, { mediaTime: key, presentedFrames });
    recorder.capture(frame, true);
    return frame;
  }
  return { recorder, capture, timeline, at: (value) => { time = value; } };
}

test("a replay joins results to the captured frame and never uses future evidence for live scores", () => {
  const { recorder, capture, timeline, at } = setup({ overlays: true });
  const a = capture(10, 1, 1);
  const b = capture(30, 1.1, 3);
  const box = { x: 0.1, y: 0.4, width: 0.3, height: 0.3 };
  at(60);
  recorder.observe(b, "tracking", { state: "confirmed", model: "mae-v5" }, { box });
  box.x = 1;
  at(80);
  recorder.observe(a, "depth", { model: "depth-v2" });
  timeline.reset();
  capture(90, 1, 1);
  at(1000);
  const saved = recorder.stop();
  const replay = () => [...replayFrames(readSession(JSON.stringify(saved)))];
  assert.deepEqual(replay(), replay());
  const [first, second, third] = replay();
  assert.equal(first.observations[0].kind, "depth");
  assert.equal(second.observations[0].overlay.box.x, 0.1);
  assert.equal(second.observations[0].completedMs, 60);
  assert.deepEqual(third.observations, []);
  assert.equal([...replayFrames(saved, { epoch: third.id.epoch })].length, 1);
  assert.deepEqual([...replayFrames(saved, { asOfMs: 50 })].map((row) => row.observations), [[], []]);
  const report = sessionReport(saved);
  assert.equal(report.presentedGaps, 1);
  assert.equal(report.tracking.missed, 2);
  assert.equal(report.tracking.p95Ms, 30);
  assert.equal(report.depth.p95Ms, 70);
  assert.equal(report.tracking.freshHz, 1);
});

test("default recording omits pixels, overlay coordinates and file identifiers, and ignores pre-start work", () => {
  const { recorder, capture, timeline, at } = setup();
  const old = timeline.identify({ key: 0, width: 1, height: 1 });
  const frame = capture(10, 1, 1);
  recorder.capture(frame, true);
  at(250);
  recorder.observe(old, "tracking", { state: "lost" });
  recorder.observe({ ...frame, drawable: { name: "private.jpg" } }, "tracking", { state: "confirmed" }, { box: {} });
  const saved = recorder.stop();
  assert.equal(saved.frames.length, 1);
  assert.equal(saved.frames[0].observations.length, 1);
  assert.doesNotMatch(JSON.stringify(saved), /private|drawable|"box"/);
  assert.equal(sessionReport(saved).tracking.freshHz, 0);
  recorder.clear();
  assert.equal(recorder.size, 0);
  assert.equal(recorder.active, false);
});

test("capture stops at its bound without silently truncating history or overwriting a session", () => {
  const { recorder, capture } = setup({ maxFrames: 2 });
  capture(0, 1, 1);
  capture(100, 2, 2);
  capture(200, 3, 3);
  assert.equal(recorder.active, false);
  assert.equal(recorder.size, 2);
  assert.equal(recorder.stop().reason, "limit");
  assert.throws(() => recorder.start());
  recorder.clear();
  recorder.start();
  assert.equal(recorder.size, 0);
});

test("reject malformed, reordered or duplicated recordings before showing a report", () => {
  const { recorder, capture } = setup();
  capture(0, 0, 1);
  capture(100, 1, 2);
  const saved = recorder.stop();
  assert.throws(() => readSession('{"frames":[]}'));
  const [a,b] = saved.frames;
  for (const frames of [[b,a], [b,b], [{ ...a, observations: [{ kind: "tracking", completedMs: -1 }] }]]) {
    assert.throws(() => readSession(JSON.stringify({ ...saved, frames })));
  }
});
