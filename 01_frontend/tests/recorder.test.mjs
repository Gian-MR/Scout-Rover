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

test("import enforces a coherent video pass, frame transform and bounded display geometry", () => {
  const { recorder, capture, at } = setup({ overlays: true });
  capture(10, 1, 1);
  const b = capture(20, 1.1, 2);
  at(21);
  recorder.observe(b, "tracking", { state: "confirmed" }, { candidates: [], wheels: null });
  const data = recorder.stop();
  const [first, last] = data.frames;
  const parse = (id, observations = last.observations) =>
    readSession(JSON.stringify({ ...data, frames: [first, { ...last, id: { ...last.id, ...id }, observations }] }));
  for (const change of [{ width: 88 }, { height: 0 }, { skipped: -1 }, { mediaMs: 80 }, { mediaMs: null },
    { crop: { x: 1, y: 0, width: 640, height: 360 } }, { calibration: -1 }]) {
    assert.throws(() => parse(change), /Invalid Scout session/);
  }
  const obs = last.observations[0];
  for (const overlay of [{ wheels: [{ x: 1, y: 1 }] }, { candidates: [{}] },
    { box: { x: "0", y: 0, width: 1, height: 1 } }, { heading: { front: 3 } }]) {
    assert.throws(() => parse({}, [{ ...obs, overlay }]), /Invalid Scout session/);
  }
  assert.throws(() => parse({}, [{ ...obs, state: { label: true } }]));
  assert.doesNotThrow(() => parse({}, [{ ...obs, overlay: { heading: { front: null, measured: 1 } } }]));
  assert.equal(sessionReport(parse({}, [obs, obs])).tracking.count, 1, "repeat inference is not a fresh frame");
  assert.doesNotThrow(() => parse({ mediaMs: 1000 }));
  assert.doesNotThrow(() => parse({ epoch: 2, sequence: 1, mediaMs: 0 }));
});

test("raw relative depth is opt-in, sampled on arrival time and restarts on a new pass", async () => {
  const { decodeDepth } = await import("../src/features/session/recorder.js");
  const values = new Float32Array([1, -2.3, 7.9, 0.5]);
  const details = { model: "depth-v2", width: 2, height: 2, low: -2.3, high: 7.9 };
  for (const rawDepth of [false, true]) {
    const { recorder, capture, timeline } = setup({ rawDepth });
    for (const [i, time] of [1, 80, 1050, 1052].entries()) {
      if (i === 3) timeline.reset();
      const media = capture(time, i, i + 1);
      recorder.observe(media, "depth", details, null, values);
    }
    const data = readSession(JSON.stringify(recorder.stop()));
    const observations = data.frames.map((entry) => entry.observations[0]);
    assert.deepEqual(observations.map((o) => !!o.depthF32LE),
      rawDepth ? [true, false, true, true] : [false, false, false, false]);
    if (rawDepth) {
      assert.deepEqual(decodeDepth(observations[0]), values);
      observations[0].depthF32LE = Buffer.from(new Float32Array(4).fill(NaN).buffer).toString("base64");
      assert.throws(() => readSession(JSON.stringify(data)), /Invalid Scout session/);
      observations[0].depthF32LE = "ABC";
      assert.throws(() => readSession(JSON.stringify(data)), /Invalid Scout session/);
    }
  }
});
