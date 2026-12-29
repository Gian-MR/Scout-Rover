import assert from "node:assert/strict";
import { test } from "node:test";
import { traversal } from "../../vision/mapping/traversability.js";

const paved = { support: true, slope: 0, step: 0, confidence: 0.95, surface: "pavement" };
const limits = { maxSlope: 12, clearance: 0.04, surfaces: { gravel: 2, grass: 3 } };

test("geometry and visibility gate every surface, including a high-confidence road label", () => {
  assert.equal(traversal(paved).cost, 1);
  for (const change of [{ support: false }, { occluded: true }, { reflection: true }, { confidence: 0.3 },
    { surface: "water" }, { surface: "unknown" }, { step: NaN }, { slope: undefined }]) {
    const result = traversal({ ...paved, ...change }, limits);
    assert.equal(result.state, "unknown");
    assert.equal(result.cost, Infinity);
  }
  assert.equal(traversal({ ...paved, blocked: true, support: false }).state, "blocked");
});

test("rough ground requires explicit measured vehicle limits and cannot beat pavement", () => {
  const rough = { ...paved, surface: "gravel", slope: -5, step: 0.01 };
  assert.equal(traversal(rough).state, "unknown");
  assert.ok(traversal(rough, limits).cost > 1);
  assert.equal(traversal({ ...rough, step: 0.05 }, limits).state, "blocked");
  assert.equal(traversal({ ...rough, slope: -20 }, limits).state, "blocked");
  assert.equal(traversal(rough, { ...limits, surfaces: { gravel: 0.2 } }).state, "unknown");
  assert.equal(traversal({ ...paved, step: 0.02 }).state, "unknown");
});

test("unsupported visibility, ambiguous vertical clearance and inconsistent physical limits withhold routes", () => {
  for (const change of [{ visible: false }, { ambiguousHeight: true }, { hazard: true }, { shadow: true },
    { surface: "grass", slope: 95 }, { selected: true }, { actor: "pedestrian" }]) {
    assert.notEqual(traversal({ ...paved, ...change }, limits).state, "clear");
  }
  assert.notEqual(traversal({ ...paved, slope: 5 }, { ...limits, maxSlope: 95 }).state, "clear");
});
