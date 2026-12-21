import assert from "node:assert/strict";
import { test } from "node:test";
import { createProjection } from "../../vision/mapping/projection.js";
import { groundPose, tireContact } from "../../vision/rover-tracking/ground-pose.js";

const camera = createProjection([0.1, 0, -32, 0, 0, 10, 0, 0.01, -1]);
function scene(heading, x = 1, y = 10, time = 1000) {
  const sin = Math.sin(heading), cos = Math.cos(heading);
  const contacts = [[-0.2, 0.3], [0.2, 0.3], [0.2, -0.3], [-0.2, -0.3]].map(([u,v]) =>
    camera.toPixel({ x: x + u*cos + v*sin, y: y - u*sin + v*cos }));
  return { camera, contacts, front: 0, time, epoch: 1, scale: "validated", vehicle: { track: 0.4, wheelbase: 0.6 } };
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + " != " + b);

test("a rigid fit tolerates an occluded tire across rotations and axle permutations", () => {
  for (const heading of [0, 0.5, Math.PI / 2, -2.8]) {
    for (let hidden = 0; hidden < 4; hidden++) {
      const input = scene(heading);
      input.contacts[hidden] = null;
      const pose = groundPose(input);
      near(pose.x, 1);
      near(pose.y, 10);
      near(pose.heading, heading);
      near(pose.residual, 0);
      const [a,b,c,d] = input.contacts;
      near(groundPose({ ...input, contacts: [b,a,d,c] }).heading, heading);
      near(groundPose({ ...input, contacts: [c,d,a,b], front: 1 }).heading, heading);
    }
  }
});

test("reversing changes velocity, never the front, and a seek drops motion history", () => {
  const previous = groundPose(scene(0));
  const input = scene(0, 1, 9.8, 1100);
  const next = groundPose(input, previous);
  near(next.velocity.y, -2);
  near(next.heading, 0);
  assert.equal(groundPose({ ...input, epoch: 2 }, previous).velocity, null);
  assert.equal(groundPose({ ...input, time: 1000 }, previous).velocity, null);
  const axis = groundPose({ ...input, front: null });
  assert.equal(axis.heading, null);
  near(axis.axis, 0);
});

test("insufficient, inconsistent or unscaled contacts cannot authorize a metric footprint", () => {
  const input = scene(0);
  assert.equal(groundPose({ ...input, scale: "lost" }), null);
  const generic = groundPose({ ...input, vehicle: null });
  near(generic.y, 10);
  assert.equal(generic.measuredDimensions, false);
  assert.equal(groundPose({ ...input, scale: "estimated" }).measuredDimensions, false);
  const inconsistent = [...input.contacts];
  inconsistent[0] = camera.toPixel({ x: 3, y: 11 });
  assert.equal(groundPose({ ...input, contacts: inconsistent }), null);
  input.contacts[0] = null;
  assert.equal(groundPose({ ...input, vehicle: null }), null);
  input.contacts[2] = null;
  assert.equal(groundPose(input), null);
});

test("a local tire edge needs foreground and visible ground, never a long shadow or crop boundary", () => {
  const width = 30, height = 30;
  const mask = new Uint8Array(width * height);
  for (let y = 9; y < 20; y++) mask.fill(1, y*width + 10, y*width + 21);
  const image = { width, height, mask };
  const wheel = { x: 15, y: 14, radius: 5 };
  assert.deepEqual(tireContact(image, wheel), { x: 15, y: 19.5 });
  assert.equal(tireContact(image, { ...wheel, hidden: true }), null);
  for (let y = 20; y < 30; y++) mask.fill(1, y*width + 10, y*width + 21);
  assert.equal(tireContact(image, wheel), null);
});

test("velocity never crosses a recording or correction, and invalid coordinate types fail closed", () => {
  const sample = { ...scene(0), session: "a", revision: 1 };
  const old = groundPose(sample);
  const moved = { ...sample, time: 1100 };
  assert.ok(groundPose(moved, old).velocity);
  assert.equal(groundPose({ ...moved, session: "b" }, old).velocity, null);
  assert.equal(groundPose({ ...moved, revision: 2 }, old).velocity, null);
  assert.equal(groundPose({ ...moved, scale: "invalid" }), null);
  assert.equal(groundPose({ ...moved, camera: { toGround: () => ({ x: NaN, y: 1 }) } }), null);
});
