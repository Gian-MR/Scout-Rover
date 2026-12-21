import assert from "node:assert/strict";
import { test } from "node:test";
import { createSessionMap } from "../../vision/mapping/session-map.js";

const floor = { x: -0.05, y: 0.05, visible: true, support: true, slope: 0, step: 0,
  elevation: 0, confidence: 0.95, surface: "floor" };
const setup = () => createSessionMap({ session: "local", epoch: 1, resolution: 0.1, scale: "validated", maxAgeMs: 500 });
const frame = (sequence, cells, view = sequence) => ({
  id: { session: "local", epoch: 1, sequence }, view, cells, time: sequence * 100,
});

test("occlusions, the selected rover and repeated views cannot clear a barrier", () => {
  const map = setup();
  map.add(frame(1, [{ ...floor, blocked: true }]));
  const before = map.snapshot(100);
  assert.equal(before.cells[0].state, "blocked");
  assert.equal(before.cells[0].col, -1);
  map.add(frame(2, [{ ...floor, occluded: true }, { ...floor, x: 1, selected: true },
    { ...floor, x: 2, visible: false }, { ...floor, x: 3, actor: "walker" }]));
  assert.equal(map.snapshot(200).cells.length, 1);
  map.add(frame(3, [floor], "north"));
  map.add(frame(4, [floor], "north"));
  assert.equal(map.snapshot(400).cells[0].state, "blocked");
  map.add(frame(5, [floor], "south"));
  const clear = map.snapshot(500);
  assert.equal(clear.cells[0].state, "clear");
  assert.equal(clear.cells[0].count, 3);
  assert.equal(before.cells[0].state, "blocked", "older revisions stay frozen");
  assert.equal(map.snapshot(1100).cells[0].state, "unknown", "stale ground stays visible but unavailable");
});

test("a corrected keyframe moves the evidence instead of duplicating it", () => {
  const map = setup();
  map.add(frame(1, [{ ...floor, blocked: true }]));
  const original = map.snapshot(100);
  map.correct(original.revision, 1, [{ ...floor, x: 1.05, blocked: true }]);
  const corrected = map.snapshot(100);
  assert.equal(corrected.cells.length, 1);
  assert.equal(corrected.cells[0].col, 10);
  assert.ok(corrected.revision > original.revision);
  assert.throws(() => map.correct(original.revision, 1, [floor]), /revision/);
  assert.throws(() => map.add(frame(1, [floor])), /order/);
  assert.throws(() => map.add({ ...frame(2, [floor]), id: { session: "other", epoch: 1, sequence: 2 } }), /session/);
  map.lose();
  assert.equal(map.snapshot(200).scale, "lost");
  assert.throws(() => map.add(frame(3, [floor])), /alignment/);
  assert.equal(setup().snapshot(0).cells.length, 0);
});

test("a return to a viewpoint never promotes previously hidden ground to clear", () => {
  const map = setup();
  map.add(frame(1, [floor, { ...floor, x: 0.15, reflection: true }]));
  map.add(frame(2, [{ ...floor, x: 0.25, support: false }]));
  assert.deepEqual(map.snapshot(200).cells.map((c) => c.state).sort(), ["clear", "unknown", "unknown"]);
  assert.throws(() => map.snapshot(50), /time/);
});

test("conflicts are order independent and a repeated viewpoint cannot clear its own obstacle", () => {
  for (const weak of [{ confidence: 0.4 }, { surface: "water" }, { step: 0.15 }, { ambiguousHeight: true }]) {
    for (const reverse of [false, true]) {
      const map = setup();
      const observations = [floor, { ...floor, ...weak }];
      map.add(frame(1, reverse ? observations.reverse() : observations));
      assert.notEqual(map.snapshot(100).cells[0].state, "clear");
    }
  }
  const map = setup();
  map.add(frame(1, [{ ...floor, blocked: true }], "east"));
  map.add(frame(2, [floor], "west"));
  map.add(frame(3, [floor], "east"));
  map.add(frame(4, [floor], "west"));
  const [cell] = map.snapshot(400).cells;
  assert.equal(cell.count, 2);
  assert.equal(cell.state, "blocked");
  map.add(frame(10, [floor], "north"));
  assert.equal(map.snapshot(1000).cells[0].state, "blocked", "stale clearance votes expire");
  map.add(frame(11, [floor], "south"));
  assert.equal(map.snapshot(1100).cells[0].state, "clear");
});

test("tracked actors survive a short dropout, extrapolate separately and then expire", () => {
  const map = setup();
  const actor = { id: "person", x: 0, y: 0, radius: 0.1, uncertainty: 0.05 };
  map.add({ ...frame(1, []), actors: [actor, { ...actor, id: "self", selected: true }] });
  map.add({ ...frame(2, []), actors: [{ ...actor, y: 0.1 }] });
  map.add(frame(3, []));
  const view = map.snapshot(300);
  assert.equal(view.actors.length, 1);
  assert.equal(view.actors[0].vy, 1);
  assert.equal(view.actors[0].y, 0.2);
  assert.equal(view.cells.length, 0);
  assert.equal(map.snapshot(2000).actors.length, 0);
  assert.throws(() => { view.actors[0].y = 3; });
});

test("memory, source and epoch bounds fail before they mutate the active map", () => {
  const options = { session: "local", epoch: 1, maxFrames: 2, maxSamples: 3 };
  assert.throws(() => createSessionMap({ ...options, scale: "guessed" }));
  const map = createSessionMap(options);
  const first = frame(1, [floor]);
  first.id.source = "clip";
  map.add(first);
  const before = map.snapshot(100);
  const other = frame(2, [floor]);
  other.id.source = "device";
  assert.throws(() => map.add(other), /source/);
  assert.throws(() => map.correct(before.revision, 1, [floor, floor, floor, floor]), /capacity/);
  assert.throws(() => map.correct(before.revision, 1, [null]));
  assert.deepEqual(map.snapshot(100), before);
  other.id.source = "clip";
  map.add(other);
  assert.throws(() => map.add({ ...frame(3, []), id: { ...first.id, sequence: 3 } }), /capacity/);
  assert.equal(map.snapshot(300).revision, before.revision + 1);
});

test("project only visible ground and supported obstacle bases on the near side of a horizon", async () => {
  const { groundSamples } = await import("../../vision/mapping/session-map.js");
  const { createProjection } = await import("../../vision/mapping/projection.js");
  const camera = createProjection([0.1, 0, -32, 0, 0, 10, 0, 0.01, -1]);
  const pixel = { x: 330, y: 200 };
  const obstacle = { kind: "base", pixel: { x: 320, y: 200 }, blocked: true, visible: true };
  const supported = { ...floor, kind: "ground", pixel };
  const cells = groundSamples(camera, { width: 640, height: 360 }, [supported, obstacle,
    { ...obstacle, kind: "roof" }, { ...supported, pixel: { x: 320, y: 80 } },
    { ...supported, pixel: { x: -1, y: 200 } }, { ...supported, occluded: true },
    { ...supported, selected: true }, { ...supported, actor: "person" }]);
  assert.equal(cells.length, 2);
  assert.equal(cells[0].x, 1);
  assert.equal(cells[0].y, 10);
  assert.equal(cells[1].blocked, true);
  assert.equal(cells[1].x, 0);
});

test("invalid slope or step values cannot disappear when merged with a good sample", () => {
  for (const change of [{ slope: undefined }, { step: undefined }, { confidence: 1.5 }]) {
    const map = setup();
    map.add(frame(1, [{ ...floor, ...change }, floor]));
    assert.equal(map.snapshot(100).cells[0].state, "unknown");
  }
});
