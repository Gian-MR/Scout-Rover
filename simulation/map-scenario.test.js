import assert from "node:assert/strict";
import { test } from "node:test";
import { toSimulation, toGround, mapScenario, scenarioCurrent } from "./map-scenario.js";
import { DEFAULT_VEHICLE } from "./vehicle.js";

const bounds = { xmin: -2, xmax: 2, ymin: -1, ymax: 2 };
const start = { x: -1, y: 0, heading: Math.PI / 2 };
const goals = [{ x: 0, y: 1 }, { x: 1, y: 0 }];
const cells = Array.from({ length: 48 }, (_, i) => ({
  col: i%8 - 4, row: Math.floor(i/8) - 2, state: "clear", cost: 1,
}));
const snapshot = { session: "A", epoch: 1, revision: 4, time: 1000, scale: "validated",
  resolution: 0.5, cells, actors: [] };
const config = { bounds, start, goals, vehicle: DEFAULT_VEHICLE, revision: 4, uncertainty: 0.02 };

test("negative coordinates, north and east round trip between ground and simulator axes", () => {
  assert.deepEqual(toSimulation(start, bounds), { x: 1, y: 2, heading: 0 });
  const north = toSimulation({ ...start, heading: 0 }, bounds);
  assert.equal(north.heading, -Math.PI / 2);
  for (const heading of [-2.8, 0, 0.6, Math.PI / 2]) {
    const back = toGround(toSimulation({ ...start, heading }, bounds), bounds);
    assert.ok(Math.abs(back.heading - heading) < 1e-10);
    assert.equal(back.x, -1);
    assert.equal(back.y, 0);
  }
});

test("freeze costs and goals from a validated revision and merge unknown and blocked cells", () => {
  const visible = cells.slice(0, -1).map((cell, i) => i === 46 ? { ...cell, state: "blocked" } : cell);
  const plan = mapScenario({ ...snapshot, cells: visible }, config);
  assert.deepEqual(plan.obstacles, [{ left: 3, top: 0, right: 4, bottom: 0.5 }]);
  assert.deepEqual(plan.goals, [{ x: 2, y: 1 }, { x: 3, y: 2 }]);
  assert.equal(plan.costs[6], null);
  assert.equal(plan.costs[8], 1);
  assert.throws(() => { plan.goals[0].x = 100; });
  assert.ok(scenarioCurrent(plan, snapshot));
  assert.equal(scenarioCurrent(plan, { ...snapshot, revision: 5 }), false);
  assert.equal(scenarioCurrent(plan, { ...snapshot, scale: "lost" }), false);
  assert.equal(scenarioCurrent(plan, { ...snapshot, session: "B" }), false);
  assert.equal(scenarioCurrent(plan, { ...snapshot, time: 2000 }), false);
});

test("reject missing scale, revision, heading, geometry and unsupported goals", () => {
  for (const scale of ["unscaled", "estimated", "lost"]) {
    assert.throws(() => mapScenario({ ...snapshot, scale }, config), /scale/);
  }
  assert.throws(() => mapScenario(snapshot, { ...config, revision: 2 }), /revision/);
  assert.throws(() => mapScenario(snapshot, { ...config, start: { ...start, heading: null } }), /heading/);
  assert.throws(() => mapScenario(snapshot, { ...config, goals: [] }), /waypoint/);
  assert.throws(() => mapScenario(snapshot, { ...config, goals: [goals[0], { x: 9, y: 0 }] }), /waypoint 2/);
  assert.throws(() => mapScenario({ ...snapshot, cells: [] }, config), /start/);
});

test("a crossing person reserves the swept area without creating a permanent wall", () => {
  const person = { x: 0, y: -0.5, vx: 0, vy: 1, radius: 0.15, uncertainty: 0.05 };
  const plan = mapScenario({ ...snapshot, actors: [person] }, config);
  assert.equal(plan.obstacles.length, 0);
  assert.equal(plan.transient.length, 1);
  const [area] = plan.transient;
  assert.ok(area.left <= 1.8 && area.right >= 2.2 && area.top <= 1.3 && area.bottom >= 2.7);
  assert.equal(mapScenario(snapshot, config).transient.length, 0);
});

test("only aligned finite survey bounds and consistent costs can create a course", () => {
  const create = (patch) => mapScenario({ ...snapshot, ...patch }, config);
  assert.throws(() => mapScenario(snapshot, { ...config, bounds: { ...bounds, ymax: 2.1 } }), /edges/);
  assert.throws(() => create({ cells: [...cells, cells[0]] }), /Duplicate/);
  assert.throws(() => create({ actors: [{ x: 0, y: NaN, radius: 1 }] }), /actor/);
  assert.throws(() => mapScenario(snapshot, { ...config, uncertainty: -0.1 }), /uncertainty/);
  const unavailable = cells.map((cell) => cell.col < -3 ? { ...cell, cost: 0 } : cell);
  assert.deepEqual(create({ cells: unavailable }).obstacles, [{ left: 0, top: 0, right: 0.5, bottom: 3 }]);
  const vehicle = { ...DEFAULT_VEHICLE, version: 5 };
  const plan = mapScenario(snapshot, { ...config, vehicle });
  vehicle.width = 0.2;
  assert.equal(plan.vehicle.width, DEFAULT_VEHICLE.width);
  assert.equal(plan.vehicleVersion, 5);
  assert.equal(scenarioCurrent(plan, snapshot, vehicle), false);
  assert.equal(scenarioCurrent(plan, snapshot, { ...DEFAULT_VEHICLE, version: 6 }), false);
});

test("the same map cannot silently swap traversal limits while a route is active", async () => {
  const { createSessionMap } = await import("../vision/mapping/session-map.js");
  const map = createSessionMap({ session: "A", epoch: 1, resolution: 0.5, scale: "validated" });
  map.add({ id: { session: "A", epoch: 1, sequence: 1 }, time: 1000, view: "top",
    cells: cells.map(({ col, row }) => ({ x: col * 0.5 + 0.25, y: row * 0.5 + 0.25,
      surface: "gravel", step: 0, slope: 0, confidence: 1, support: true, visible: true })) });
  const limits = { clearance: 0.05, maxSlope: 10, surfaces: { gravel: 3 } };
  const plan = mapScenario(map.snapshot(1000, limits), { ...config, revision: 1 });
  assert.equal(scenarioCurrent(plan, map.snapshot(1000, limits)), true);
  assert.equal(scenarioCurrent(plan, map.snapshot(1000)), false);
  assert.equal(scenarioCurrent(plan, map.snapshot(1000, { ...limits, surfaces: { gravel: 8 } })), false);
});
