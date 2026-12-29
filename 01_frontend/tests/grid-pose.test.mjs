import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateParked } from "../../vision/mapping/evaluate-parked.js";

function trial() {
  // Each 0.5 m tile spans 200 pixels. A 5 cm raised hub sits 10 px above the floor.
  const grid = { state: "tracked", toGrid: [[0.005, 0, 0], [0, 0.005, 0], [0, 0, 1]], vertical: [0, -100, 0] };
  const frames = [0, 1, 2].map(frame => ({ frame, width: 640, height: 480, mediaMs: frame * 100, grid }));
  frames[2].grid = { state: "lost" };
  const samples = frames.map(({ frame }) => ({
    frame, wheels: [[120, 70], [280, 70], [280, 310], [120, 310]].map(([x, y]) => ({ x, y })), front: 0,
  }));
  const motion = { clip: "test", gridSeed: { tileMetres: 0.5 }, frames };
  return { motion, observations: { clip: "test", samples }, vehicle: { wheelRadius: 0.05, track: 0.4, wheelbase: 0.6 } };
}

test("raised wheels yield an estimated center and a camera outage leaves a gap", () => {
  const report = evaluateParked(trial());
  assert.equal(report.scale, "estimated");
  assert.equal(report.summary.positions, 2);
  assert.equal(report.rows[2].pose, null);
  const pose = report.rows[0].pose;
  assert.ok(Math.abs(pose.x - 0.5) < 1e-8 && Math.abs(pose.y + 0.5) < 1e-8);
  assert.ok(Math.abs(pose.heading) < 1e-8);
  assert.equal(report.summary.p95SpreadCm, 0);
});

test("unrelated media or a shifted wheel sequence cannot score a trial", () => {
  const data = trial();
  data.observations.clip = "other";
  assert.throws(() => evaluateParked(data), /clip/);
  data.observations.clip = "test";
  data.observations.samples[1].frame = 2;
  assert.throws(() => evaluateParked(data), /frame/);
});

test("a neat rectangle the wrong size cannot stand in for the selected rover", () => {
  const data = trial();
  data.vehicle.wheelbase = 0.3;
  assert.equal(evaluateParked(data).summary.positions, 0);
});

test("landmark drift excludes seed marks and counts missing projections", () => {
  const data = trial();
  data.landmarks = { 0: { "0,0": [90, 90] }, 1: { "1,1": [204, 200] }, 2: { "1,1": [200, 200] } };
  const { floor } = evaluateParked(data).summary;
  assert.equal(floor.total, 2);
  assert.equal(floor.scored, 1);
  assert.ok(Math.abs(floor.p95Cm - 1) < 1e-8);
});
