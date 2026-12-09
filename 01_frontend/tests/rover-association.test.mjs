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
