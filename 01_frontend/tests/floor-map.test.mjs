import { test } from "node:test";
import assert from "node:assert/strict";
import { cameraFoot, tileCorners, createGridStream } from "../src/features/camera/grid-stream.js";

test("only clockwise convex tiles can initialize, even when points are entered in reverse", () => {
  const points = [[0, 0], [100, 0], [100, 100], [0, 100]];
  assert.deepEqual(tileCorners(points), points);
  assert.deepEqual(tileCorners([points[0], points[3], points[2], points[1]]), points);
  assert.equal(tileCorners([points[0], points[2], points[1], points[3]]), null);
  assert.equal(tileCorners([...points.slice(0, 3), [100, 100]]), null);
});

test("camera footprint projects vertical vanishing point into the tile plane", () => {
  const grid = { toGrid: [[0.01, 0, -2], [0, 0.01, -1], [0, 0, 1]], vertical: [-150, -100, -0.5] };
  assert.deepEqual(cameraFoot(grid), [1, 1]);
});

test("a busy map skips frames, discard late results after reset and stop at gaps", async () => {
  const results = [];
  const stream = createGridStream(result => results.push(result));
  const pending = Promise.withResolvers();
  stream.start();
  const old = stream.sample(10, () => pending.promise);
  await stream.sample(100, () => { throw Error("busy"); });
  stream.stop();
  stream.start();
  await stream.sample(200, async seq => ({ state: "anchor", seq }));
  pending.resolve({ state: "tracked" });
  await old;
  assert.deepEqual(results, [{ state: "anchor", seq: 0 }]);
  await stream.sample(800, () => { throw Error("gap"); });
  assert.equal(results[1].state, "lost");
  assert.equal(stream.active, false);
});

test("frames held during calibration run in order before live sampling resumes", async () => {
  const seen = [], results = [];
  const stream = createGridStream(result => results.push(result));
  const send = time => async seq => {
    seen.push([time, seq]);
    return { state: seq ? "tracked" : "anchor", seq };
  };
  stream.hold();
  for (const time of [0, 40, 100, 200]) if (stream.wants(time)) await stream.sample(time, send(time));
  assert.deepEqual(seen, []);
  const drained = stream.start();
  assert.equal(stream.behind, true);
  await stream.sample(300, send(300));
  await drained;
  assert.deepEqual(seen, [[0, 0], [100, 1], [200, 2], [300, 3]]);
  assert.equal(stream.behind, false);
  await stream.sample(360, send(360));
  assert.deepEqual(seen.at(-1), [360, 4]);
  assert.equal(results.length, 5);
});

test("a failed request or lost grid ends the run, and a stopped backlog never resumes", async () => {
  const results = [];
  const stream = createGridStream(result => results.push(result));
  stream.start();
  await stream.sample(0, async () => { throw Error("offline"); });
  assert.deepEqual(results, [{ state: "lost", reason: "offline" }]);
  assert.equal(stream.active, false);
  stream.hold();
  const pending = Promise.withResolvers();
  await stream.sample(0, () => pending.promise);
  await stream.sample(100, () => { throw Error("stopped"); });
  const drained = stream.start();
  stream.stop();
  pending.resolve({ state: "anchor" });
  await drained;
  assert.equal(results.length, 1);
});

test("holding too long or across a video gap reports a stale calibration", async () => {
  for (const times of [Array.from({ length: 460 }, (_, i) => i * 100), [0, 900]]) {
    const results = [];
    const stream = createGridStream(result => results.push(result));
    stream.hold();
    for (const time of times) await stream.sample(time, async () => ({ state: "tracked" }));
    assert.equal(results.length, 1);
    assert.equal(results[0].state, "lost");
    assert.equal(stream.holding, false);
  }
});
