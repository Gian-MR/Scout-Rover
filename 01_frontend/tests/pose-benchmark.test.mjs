import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluatePose } from "../../vision/mapping/evaluate-pose.js";

const pixel = (x, y, shift = 0) => ({ x: 100 * x + 320 + shift, y: 400 - 100 * y });
const corners = [[-2, 0], [2, 0], [2, 3], [-2, 3]].map(([x, y]) => ({ pixel: pixel(x, y), ground: { x, y } }));
const checks = [
  { a: pixel(-1, 1), b: pixel(1, 1), metres: 2 },
  { a: pixel(0, 1), b: pixel(0, 2), metres: 1 },
];
function data() {
  const frames = [], samples = [];
  for (let i = 0; i < 8; i++) {
    const x = i < 3 ? 0 : 0.2 * (i - 2);
    const shift = 14 * i;
    const anchor = i < 7 ? 0 : 7;
    const state = i === 6 ? "lost" : i === anchor ? "anchor" : "tracked";
    const toAnchor = state === "lost" ? null : [[1, 0, i === 7 ? 0 : -shift], [0, 1, 0], [0, 0, 1]];
    frames.push({ frame: i, mediaMs: 100 * i, width: 640, height: 480, adaptive: { anchor, state, toAnchor } });
    const contacts = [[-0.2, 0.3], [0.2, 0.3], [0.2, -0.3], [-0.2, -0.3]]
      .map(([u, v]) => pixel(x + u, 1 + v, shift));
    if (i === 4) contacts[1] = null;
    samples.push({ frame: i, contacts, phase: i < 3 ? "parked" : "moving", front: i === 2 ? null : 0,
      reference: { x, y: 1, heading: 0 } });
  }
  return { motion: { direction: "source pixels to segment anchor pixels", frames },
    trial: { anchor: 0, corners, checks, samples, vehicle: { wheelbase: 0.6, track: 0.4 } } };
}

test("motion compensation separates the camera pan from measured rover movement", () => {
  const { motion, trial } = data();
  const report = evaluatePose(motion, trial);
  assert.deepEqual(report, evaluatePose(motion, trial));
  assert.equal(report.scale.state, "validated");
  const { parked, moving } = report.groups;
  assert.equal(parked.total, 3);
  assert.equal(parked.positions, 3);
  assert.ok(parked.p95Metres < 1e-8);
  assert.equal(parked.within20, 2, "a missing front is a miss");
  assert.equal(moving.positions, 3);
  assert.equal(moving.longestGapSamples, 2);
  assert.ok(moving.medianMetres < 1e-8);
  assert.ok(Math.abs(report.rows[3].pose.velocity.x - 2) < 1e-8);
  assert.equal(report.rows[6].reason, "Camera tracking lost");
  assert.equal(report.rows[7].reason, "Different anchor");
  const unassisted = evaluatePose(motion, { ...trial, vehicle: null });
  assert.equal(unassisted.groups.moving.positions, 2);
});

test("scale checks, order and the visibility of each reference are independent of estimator output", () => {
  const { motion, trial } = data();
  const estimated = evaluatePose(motion, { ...trial, checks: [] });
  assert.equal(estimated.scale.state, "estimated");
  assert.equal(estimated.groups.parked.positions, 0);
  assert.equal(estimated.groups.parked.p95Metres, null);
  const lost = evaluatePose(motion, { ...trial, checks: [{ ...checks[0], metres: 3 }] });
  assert.equal(lost.scale.state, "lost");
  assert.equal(lost.rows[0].pose, null);
  const [a, b] = trial.samples;
  assert.throws(() => evaluatePose(motion, { ...trial, samples: [b, a] }), /order/);
  assert.throws(() => evaluatePose(motion, { ...trial, samples: [{ ...a, frame: 101 }] }), /frame/);
  const hidden = evaluatePose(motion, { ...trial, samples: [{ ...a, visible: false }, b] });
  assert.equal(hidden.groups.parked.total, 1);
  assert.equal(hidden.groups.parked.hidden, 1);
  const crop = evaluatePose(motion, { ...trial, samples: [{ ...a, contacts: a.contacts.map(() => ({ x: -1, y: 200 })) }] });
  assert.equal(crop.groups.parked.positions, 0);
});
