import assert from "node:assert/strict";
import { test } from "node:test";
import { createTrackingGaps } from "../src/features/camera/video-playback.js";

test("removing one mark leaves other gaps and ignores the rest of an ongoing loss", () => {
  const gaps = createTrackingGaps();
  gaps.observe("recovering", 1);
  gaps.observe("confirmed", 2);
  gaps.observe("lost", 4);
  gaps.remove(gaps.ranges[1]);
  gaps.observe("lost", 5);
  gaps.observe("confirmed", 6);
  assert.deepEqual(gaps.ranges, [{ kind: "rover", start: 1, end: 2 }]);
  gaps.observe("recovering", 7);
  assert.equal(gaps.ranges.length, 2);
  gaps.clear();
  gaps.observe("lost", 8);
  assert.deepEqual(gaps.ranges, []);
  gaps.interrupt();
  gaps.observe("lost", 1);
  assert.deepEqual(gaps.ranges, [{ kind: "rover", start: 1, end: 1 }]);
});

test("recovery and loss form one gap until the rover is confirmed again", () => {
  const gaps = createTrackingGaps();
  gaps.observe("searching", 0);
  gaps.observe("confirmed", 1);
  gaps.observe("searching", 2); // manual release
  gaps.observe("waiting", null);
  gaps.observe("confirmed", 3);
  assert.deepEqual(gaps.ranges, []);
  gaps.observe("recovering", 3.2);
  gaps.observe("lost", 4.5);
  gaps.observe("confirmed", 5);
  assert.deepEqual(gaps.ranges, [{ kind: "rover", start: 3.2, end: 5 }]);
});

test("seeks and loops preserve brief losses without marking skipped footage", () => {
  const gaps = createTrackingGaps();
  gaps.observe("recovering", 8);
  gaps.interrupt();
  gaps.observe("confirmed", 22);
  gaps.observe("lost", 24);
  gaps.observe("waiting", null);
  gaps.observe("confirmed", 0);
  assert.deepEqual(gaps.ranges, [{ kind: "rover", start: 8, end: 8 }, { kind: "rover", start: 24, end: 24 }]);
});

test("overlapping passes merge in time order and successful replays keep prior gaps", () => {
  const gaps = createTrackingGaps();
  for (const [start, end] of [[6, 8], [1, 2], [4, 5], [1.5, 7], [3, 5]]) {
    gaps.observe("recovering", start);
    gaps.observe("confirmed", end);
  }
  gaps.observe("confirmed", 1);
  gaps.observe("confirmed", 8);
  assert.deepEqual(gaps.ranges, [{ kind: "rover", start: 1, end: 8 }]);
});

test("skeleton loss requires an enabled skeleton and a locked rover", () => {
  const gaps = createTrackingGaps();
  gaps.observe("searching", 0, false);
  gaps.observe("confirmed", 1, null);
  gaps.observe("confirmed", 2, true);
  assert.deepEqual(gaps.ranges, []);
  gaps.observe("confirmed", 3, false);
  gaps.observe("recovering", 4, false);
  gaps.observe("lost", 5, false);
  gaps.observe("confirmed", 6, false);
  gaps.observe("confirmed", 7, null);
  gaps.observe("confirmed", 8, null);
  assert.deepEqual(gaps.ranges, [
    { kind: "skeleton", start: 3, end: 4 },
    { kind: "rover", start: 4, end: 6 },
    { kind: "skeleton", start: 6, end: 7 },
  ]);
});

test("overlapping losses on different passes can be removed independently", () => {
  const gaps = createTrackingGaps();
  gaps.observe("lost", 2);
  gaps.observe("confirmed", 4, true);
  gaps.interrupt();
  gaps.observe("confirmed", 1, false);
  gaps.observe("confirmed", 5, true);
  gaps.remove(gaps.ranges[0]);
  assert.deepEqual(gaps.ranges, [{ kind: "rover", start: 2, end: 4 }]);
  gaps.clear();
  assert.deepEqual(gaps.ranges, []);
});
