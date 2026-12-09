import assert from "node:assert/strict";
import { test } from "node:test";
import { createRoverAssociation } from "../../vision/rover-tracking/rover-association.js";

const rover = { x: 0.2, y: 0.2, width: 0.3, height: 0.2, confidence: 0.6 };
const other = { ...rover, x: 0.6, confidence: 0.9 };
const nearby = { ...rover, x: 0.25 };
const tag = {
  id: 0,
  center: { x: 0.35, y: 0.3 },
  corners: [
    { x: 0.3, y: 0.25 },
    { x: 0.4, y: 0.25 },
    { x: 0.4, y: 0.35 },
    { x: 0.3, y: 0.35 },
  ],
};

test("only a uniquely matched rover tag confirms a candidate", () => {
  const association = createRoverAssociation();
  assert.equal(association.update([rover], null, 0).state, "searching");
  assert.deepEqual(association.observation.candidates, [rover]);
  assert.equal(association.update([rover], { ...tag, id: 1 }, 25).state, "searching");
  assert.equal(association.update([rover, nearby], tag, 50).state, "searching");
  assert.deepEqual(association.update([other, rover], tag, 100), {
    state: "confirmed",
    box: rover,
    tag,
    candidates: [other],
  });
  assert.deepEqual(association.update([other], tag, 200), {
    state: "lost",
    box: null,
    tag: null,
    candidates: [other],
  });
});

test("brief tag loss can coast on one nearby box without a stale heading", () => {
  const association = createRoverAssociation();
  association.update([rover], tag, 100);
  assert.deepEqual(association.update([nearby, other], null, 350), {
    state: "coasting",
    box: nearby,
    tag: null,
    candidates: [other],
  });
  assert.equal(association.update([nearby], null, 800).state, "coasting");
  assert.equal(association.expire(1099).state, "coasting");
  assert.equal(association.expire(1100).state, "lost");
  assert.deepEqual(association.observation.candidates, [nearby]);
  assert.equal(association.update([nearby], null, 1200).state, "lost");
  assert.equal(association.update([nearby], tag, 1250).state, "confirmed");
});

test("coasting ends if a detection is absent or spatially ambiguous", () => {
  const association = createRoverAssociation();
  association.update([rover], tag, 100);
  assert.equal(association.update([other], null, 400).state, "lost");
  association.update([rover], tag, 500);
  assert.equal(association.update([rover, nearby], null, 700).state, "lost");
});

test("expiry and source reset cannot leave an old observation active", () => {
  const association = createRoverAssociation();
  association.update([rover], tag, 100);
  association.expire(1000);
  assert.equal(association.update([rover], tag, 200).state, "lost");
  assert.equal(association.update([rover], tag, 950).state, "confirmed");
  assert.equal(association.update([other], tag, 900).state, "confirmed");
  association.reset();
  assert.deepEqual(association.observation.candidates, []);
  assert.equal(association.update([rover], null, 0).state, "searching");
  assert.deepEqual(association.expire(750).candidates, []);
});
