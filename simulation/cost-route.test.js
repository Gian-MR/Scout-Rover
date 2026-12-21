import { test } from "node:test";
import assert from "node:assert/strict";
import { planRoute, planCostRoute } from "./plan-route.js";
import { planWaypoints } from "./waypoint-driver.js";
import { mapScenario } from "./map-scenario.js";
import { DEFAULT_VEHICLE } from "./vehicle.js";
import { routeCost } from "./cost-route.js";

function course(resolution, cell, uncertainty = 0, actors = []) {
  const cells = [];
  for (let row = 0; row < 6 / resolution; row++) for (let col = 0; col < 10 / resolution; col++) {
    const cost = cell((col + 0.5) * resolution, (row + 0.5) * resolution);
    if (cost !== null) cells.push({ col, row, state: "clear", cost });
  }
  const snapshot = { session: "map", epoch: 0, revision: 1, time: 0, scale: "validated", cells, actors, resolution };
  return mapScenario(snapshot, {
    bounds: { xmin: 0, xmax: 10, ymin: 0, ymax: 6 }, revision: 1, uncertainty, vehicle: DEFAULT_VEHICLE,
    start: { x: 1, y: 3, heading: Math.PI / 2 }, goals: [{ x: 9, y: 3 }],
  });
}
const route = (scenario) => planWaypoints({ ...scenario, goal: scenario.goals[0] });

test("cost-aware search chooses a longer paved path over a short gravel crossing", () => {
  const grid = { rover: { x: 0, y: 2 }, target: { x: 8, y: 2 }, cols: 9, rows: 5 };
  const costs = Array.from({ length: 45 }, (_, i) => i >= 20 && i <= 24 ? 6 : 1);
  const shortest = planRoute({ ...grid, blocked: () => false });
  const best = planCostRoute({ ...grid, costs });
  assert.equal(shortest.length, 9);
  assert.ok(shortest.some(({ x, y }) => costs[y * 9 + x] === 6));
  assert.ok(best.length && best.every(({ x, y }) => costs[y * 9 + x] === 1));
  assert.deepEqual(best.at(-1), grid.target);
  assert.deepEqual(best[0], grid.rover);
});

test("diagonal moves cannot cut blocked corners or enter unsupported cells", () => {
  const grid = { rover: { x: 0, y: 0 }, target: { x: 1, y: 1 }, cols: 2, rows: 2 };
  assert.deepEqual(planCostRoute({ ...grid, costs: [1, null, null, 1] }), []);
  assert.deepEqual(planCostRoute({ ...grid, costs: [1, 1, 1, NaN] }), []);
  assert.deepEqual(planCostRoute({ ...grid, costs: [1, 1, 1, 1] }), [grid.rover, grid.target]);
});

for (const size of [0.05, 0.1]) {
  test(size + " m costs survive direct-path checks and smoothing", () => {
    const scenario = course(size, (x, y) => x > 3 && x < 7 && y > 2 && y < 4 ? 6 : 1);
    const direct = [scenario.start, scenario.goals[0]];
    const path = route(scenario);
    assert.ok(path.length > 2 && path.length < 10);
    assert.deepEqual(path, route(scenario));
    assert.ok(Math.abs(routeCost(scenario, direct) - 28) < 1e-7);
    const cost = routeCost(scenario, path);
    assert.ok(cost > 8 && cost < 9, "paved detour costs " + cost);
    assert.deepEqual(route(course(size, () => 1)), direct);
  });
  test(size + " m unknown areas, crossing actors and uncertain narrow gaps constrain the whole body", () => {
    const wall = course(size, (x) => x > 4.9 && x < 5.1 ? null : 1);
    assert.deepEqual(route(wall), []);
    assert.equal(routeCost(wall, [wall.start, wall.goals[0]]), Infinity);
    const gap = (x, y) => x > 4.9 && x < 5.1 && Math.abs(y - 3) > 0.5 ? null : 1;
    assert.equal(route(course(size, gap)).length, 2, "one application of footprint clearance");
    assert.deepEqual(route(course(size, gap, 0.2)), []);
    const actor = { x: 5, y: 0, radius: 0.2, vy: 6 };
    assert.deepEqual(route(course(size, () => 1, 0, [actor])), []);
  });
}

test("weighted paths match a Dijkstra reference on varied cost grids", () => {
  let seed = 791;
  const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;
  for (let trial = 0; trial < 60; trial++) {
    const cols = 8, rows = 6;
    const costs = Array.from({ length: cols * rows }, () => random() < 0.22 ? null : Math.ceil(random() * 5));
    costs[0] = costs[costs.length - 1] = 1;
    const path = planCostRoute({ rover: { x: 0, y: 0 }, target: { x: cols - 1, y: rows - 1 }, cols, rows, costs });
    const current = new Set(costs.keys());
    const best = Array(costs.length).fill(Infinity);
    best[0] = 0;
    const edge = (i, j) => {
      const x = i % cols, y = Math.floor(i / cols), u = j % cols, v = Math.floor(j / cols);
      const length = Math.hypot(x - u, y - v);
      if (!costs[j] || !costs[y * cols + u] || !costs[v * cols + x] || length > Math.SQRT2) return Infinity;
      return length * (costs[i] + costs[j]) / 2;
    };
    while (current.size) {
      const i = [...current].sort((a, b) => best[a] - best[b])[0];
      if (!Number.isFinite(best[i])) break;
      current.delete(i);
      for (const j of current) best[j] = Math.min(best[j], best[i] + edge(i, j));
    }
    if (!path.length) assert.equal(best.at(-1), Infinity);
    else {
      let cost = 0, previous = 0;
      for (const { x, y } of path) {
        const index = y * cols + x;
        cost += edge(previous, index);
        previous = index;
      }
      assert.ok(Math.abs(cost - best.at(-1)) < 1e-8);
    }
  }
});
