import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoverAssociation } from "../../vision/rover-tracking/rover-association.js";

const rover = { x: 0.2, y: 0.2, width: 0.3, height: 0.2, confidence: 0.6 };
const other = { ...rover, x: 0.6, confidence: 0.9 };
const nearby = { ...rover, x: 0.25 };

test("only an explicit selection locks a rover, even when another car scores higher", () => {
  const association = createRoverAssociation();
  assert.equal(association.select(0), false);
  assert.equal(association.update([other, rover], 0).state, "searching");
  assert.equal(association.select(1), true);
  assert.deepEqual(association.observation, { state: "confirmed", box: rover, candidates: [other] });
  assert.deepEqual(association.update([nearby, other], 250), {
    state: "confirmed", box: nearby, candidates: [other],
  });
  assert.equal(association.select(0), true);
  assert.equal(association.observation.box, other);
});

test("releasing a lock keeps the detections selectable and cancels automatic recovery", () => {
  const association = createRoverAssociation();
  association.update([other, rover], 100);
  association.select(1);
  association.deselect();
  assert.deepEqual(association.observation, { state: "searching", box: null, candidates: [other, rover] });
  assert.equal(association.update([nearby], 350).state, "searching");
  assert.equal(association.select(0), true);
  assert.equal(association.observation.box, nearby);
});

test("a nearby return after leaving the frame recovers the lock", () => {
  const association = createRoverAssociation();
  const edge = { ...rover, x: 0.85, width: 0.15 };
  const returning = { ...edge, x: 0.79, width: 0.18 };
  association.update([edge], 100);
  association.select(0);
  assert.deepEqual(association.update([], 350), { state: "recovering", box: null, candidates: [] });
  assert.deepEqual(association.update([rover], 600), { state: "recovering", box: null, candidates: [rover] });
  assert.equal(association.update([returning, rover], 850).box, returning);
});

test("an ambiguous match requires a fresh selection", () => {
  const association = createRoverAssociation();
  association.update([rover], 100);
  association.select(0);
  assert.deepEqual(association.update([nearby, rover], 350), {
    state: "lost", box: null, candidates: [nearby, rover],
  });
  assert.equal(association.update([nearby], 600).state, "lost");
  assert.equal(association.select(0), true);
  assert.equal(association.observation.box, nearby);
});

test("a previously unselected car near the last match cannot take over the lock", () => {
  const association = createRoverAssociation();
  const approaching = { ...other, x: 0.43 };
  const closer = { ...other, x: 0.35 };
  association.update([rover, approaching], 100);
  association.select(0);
  assert.equal(association.update([approaching], 350).state, "recovering");
  assert.deepEqual(association.update([closer], 600), {
    state: "lost", box: null, candidates: [closer],
  });
});

test("a late return stays unselected and stale results cannot revive a lock", () => {
  const association = createRoverAssociation();
  association.update([rover], 100);
  association.select(0);
  assert.equal(association.expire(850).state, "recovering");
  assert.equal(association.update([rover], 90).state, "recovering");
  assert.deepEqual(association.expire(1300), { state: "lost", box: null, candidates: [] });
  assert.equal(association.update([nearby], 1400).state, "lost");
  association.reset();
  assert.deepEqual(association.observation.candidates, []);
  assert.equal(association.update([rover], 0).state, "searching");
});

// Bottom-edge exit and return in IMG_1866. The camera pans while the rover is out of view.
const exiting = { x: 0.458, y: 0.757, width: 0.223, height: 0.243, confidence: 0.32 };
const entering = { x: 0.091, y: 0.758, width: 0.225, height: 0.242, confidence: 0.83 };
const returned = { x: 0.084, y: 0.712, width: 0.228, height: 0.283, confidence: 0.86 };
const verified = { resembles: () => true };

function afterExit(others = []) {
  const tracker = createRoverAssociation();
  tracker.update([exiting, ...others], 0);
  tracker.select(0);
  tracker.update([], 100);
  return tracker;
}

test("a displaced return needs visual evidence and a second consistent detection on the exit edge", () => {
  const tracker = afterExit();
  assert.equal(tracker.update([entering], 660, verified).state, "recovering");
  assert.equal(tracker.update([returned], 700, verified).box, returned);
  assert.equal(tracker.update([returned], 730).state, "confirmed");
});

test("a different edge, poor visual match, competing rover or expired return cannot steal the lock", () => {
  const wrongEdge = { ...entering, y: 0 };
  const small = { ...entering, width: 0.05 };
  const weak = { ...entering, confidence: 0.12 };
  for (const boxes of [[wrongEdge], [small], [weak], [entering, { ...entering, x: 0.77 }]]) {
    const tracker = afterExit();
    tracker.update(boxes, 610, verified);
    assert.equal(tracker.update(boxes, 670, verified).box, null);
  }
  for (const evidence of [{}, { resembles: () => false }]) {
    const tracker = afterExit();
    tracker.update([entering], 610, evidence);
    assert.equal(tracker.update([returned], 670, evidence).box, null);
  }
  const distracted = afterExit([entering]);
  distracted.update([entering], 610, verified);
  assert.equal(distracted.update([returned], 670, verified).box, null);
  const expired = afterExit();
  expired.update([entering], 1160, verified);
  assert.equal(expired.update([returned], 1200, verified).state, "lost");
});

test("a visual match bridges short detector gaps without extending the last detector timestamp", () => {
  const tracker = createRoverAssociation();
  tracker.update([rover], 0);
  tracker.select(0);
  const tracked = { x: 0.23, y: 0.21, width: 0.3, height: 0.2 };
  assert.equal(tracker.update([], 60, { tracked }).box, tracked);
  assert.equal(tracker.update([], 150, { tracked }).box, tracked);
  assert.equal(tracker.update([], 350, { tracked }).state, "recovering");
  assert.equal(tracker.update([], 380, { tracked }).box, null);
  assert.equal(tracker.expire(1200).state, "lost");
});

test("measured motion can follow a fast pan but does not bypass ambiguity, selection or release", () => {
  const tracker = createRoverAssociation();
  const moved = { ...rover, x: 0.48 };
  const tracked = { x: 0.47, y: 0.2, width: 0.3, height: 0.2 };
  assert.equal(tracker.update([rover], 0, { tracked }).box, null);
  tracker.select(0);
  assert.equal(tracker.update([moved], 100, { tracked }).box, moved);
  tracker.deselect();
  assert.equal(tracker.update([], 150, { tracked }).box, null);
  tracker.update([rover], 200);
  tracker.select(0);
  assert.equal(tracker.update([moved, rover], 290, { tracked }).state, "lost");
});

test("a projected box cannot keep the lock alive beyond a frame edge", () => {
  const tracker = createRoverAssociation();
  tracker.update([exiting], 0);
  tracker.select(0);
  const tracked = { ...exiting, y: 0.86 };
  assert.equal(tracker.update([], 40, { tracked }).box, null);
});

test("a one-frame split across the two axles can use a verified whole-car track", () => {
  const car = { x: 0.568, y: 0.260, width: 0.293, height: 0.526, confidence: 0.917 };
  const halves = [
    { x: 0.623, y: 0.445, width: 0.284, height: 0.34, confidence: 0.927 },
    { x: 0.620, y: 0.249, width: 0.279, height: 0.341, confidence: 0.539 },
  ];
  const tracked = { x: 0.618, y: 0.25, width: 0.293, height: 0.526 };
  const tracker = createRoverAssociation();
  tracker.update([car], 0);
  tracker.select(0);
  assert.deepEqual(tracker.update(halves, 50, { tracked }), { state: "confirmed", box: tracked, candidates: [] });
  const whole = { ...car, x: 0.66 };
  assert.equal(tracker.update([whole], 100).box, whole);
  assert.equal(tracker.update([whole, { ...whole, x: 0.62 }], 150, { tracked }).state, "lost");
});

test("the visible width can more than double as a clipped rover comes back into view", () => {
  const sliver = { x: 0.92, y: 0.06, width: 0.08, height: 0.61, confidence: 0.56 };
  const partial = { x: 0.83, y: 0.05, width: 0.17, height: 0.66, confidence: 0.87 };
  const back = { x: 0.69, y: 0.15, width: 0.31, height: 0.57, confidence: 0.94 };
  const tracker = createRoverAssociation();
  tracker.update([sliver], 0);
  tracker.select(0);
  assert.equal(tracker.update([partial], 85).box, partial);
  assert.equal(tracker.update([back], 156).box, back);
  tracker.reset();
  tracker.update([sliver], 0);
  tracker.select(0);
  assert.equal(tracker.update([{ ...partial, x: 0.74 }], 85).box, null);
  assert.equal(tracker.update([partial], 450).box, null);
});

test("a visual match may touch the border, but releasing it only offers real detections", () => {
  const tracker = createRoverAssociation();
  const clipped = { ...rover, x: 0 };
  tracker.update([clipped, other], 0);
  tracker.select(0);
  const tracked = { x: -0.008, y: clipped.y, width: clipped.width, height: clipped.height };
  assert.equal(tracker.update([other], 40, { tracked }).box, tracked);
  tracker.deselect();
  assert.deepEqual(tracker.observation, { state: "searching", box: null, candidates: [other] });
  assert.equal(tracker.select(1), false);
  assert.equal(tracker.update([clipped], 75).box, null);
});
