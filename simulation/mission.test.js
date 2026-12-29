import assert from "node:assert/strict";
import { test } from "node:test";
import { simulateMission, createPlayback } from "./mission.js";
import { createEnvironment, GOAL_RADIUS, STOPPED_SPEED } from "./environment.js";
import { canOccupy, distance } from "./geometry.js";
import { DEFAULT_VEHICLE } from "./vehicle.js";
import { mapScenario } from "./map-scenario.js";

const course = {
  world: { width: 12, height: 8 }, vehicle: DEFAULT_VEHICLE,
  start: { x: 2, y: 4, heading: 0 }, obstacles: [],
  goals: [{ x: 5, y: 4 }, { x: 8, y: 5 }, { x: 10, y: 6 }],
};

test("ordered legs brake at every waypoint and carry actual arrival heading and position forward", () => {
  const plan = simulateMission(course);
  assert.equal(plan.outcome, "ready");
  assert.deepEqual(plan, simulateMission(course));
  assert.equal(plan.legs.length, 3);
  for (const [index, leg] of plan.legs.entries()) {
    assert.deepEqual(leg.goal, course.goals[index]);
    assert.ok(distance(leg.end, leg.goal) <= GOAL_RADIUS);
    assert.ok(Math.abs(leg.end.speed) <= STOPPED_SPEED);
    const start = index === 0 ? course.start : plan.legs[index - 1].end;
    assert.equal(distance(leg.start, start), 0);
    assert.equal(leg.start.heading, start.heading);
  }
  assert.ok(Math.abs(plan.legs[2].start.heading) > 0.1);
  const final = plan.steps.at(-1);
  assert.equal(final.waypoint, 3);
  assert.equal(final.arrived, true);
  assert.ok(plan.steps.every(({ observation }) => canOccupy(observation, course.world, course.vehicle, [])));
});

test("single targets, reverse legs and a waypoint at the start have a bounded stopped result", () => {
  const goal = { x: 1, y: 4 };
  const single = simulateMission({ ...course, goal, goals: undefined });
  assert.deepEqual(single, simulateMission({ ...course, goals: [goal] }));
  assert.equal(single.outcome, "ready");
  assert.ok(single.steps.some(({ action }) => action.throttle < 0));
  const stationary = simulateMission({ ...course, goals: [course.start] });
  assert.equal(stationary.steps.length, 1);
  assert.ok(stationary.steps[0].arrived);
});

test("a blocked second leg never skips to a reachable third one", () => {
  const wall = { left: 6, right: 7, top: 0, bottom: 8 };
  const blocked = simulateMission({ ...course, obstacles: [wall], goals: [...course.goals.slice(0, 2), { x: 1, y: 4 }] });
  assert.equal(blocked.outcome, "unreachable");
  assert.equal(blocked.failedWaypoint, 2);
  assert.equal(blocked.legs.length, 1);
  assert.equal(blocked.steps.length, 0, "a partial mission is not executable");
  assert.throws(() => createPlayback(blocked), /feasible/);
  assert.throws(() => simulateMission({ ...course, goals: [] }), /waypoint/);
});

test("a geometric shortcut that the steering model cannot follow is never offered to playback", () => {
  const tight = { ...course, vehicle: { ...DEFAULT_VEHICLE, maxSteering: 1 }, goals: [{ x: 2, y: 6 }] };
  const failed = simulateMission(tight);
  assert.ok(["collision", "timeout"].includes(failed.outcome));
  assert.equal(failed.failedWaypoint, 1);
  assert.equal(failed.steps.length, 0);
  assert.equal(simulateMission({ ...course, maxSteps: 1 }).outcome, "timeout");
});

test("uncertainty and transient reservations participate in every swept-body collision check", () => {
  const { goals, ...config } = course;
  const wall = { left: 3.5, right: 3.6, top: 4.25, bottom: 5 };
  const drive = (uncertainty) => {
    const env = createEnvironment({ ...config, uncertainty });
    env.reset({ ...config, goal: goals[0], transient: [wall] });
    for (let i = 0; i < 25; i++) {
      const result = env.step({ throttle: 1, steering: 0 });
      if (result.terminated) return result.info.outcome;
    }
    return null;
  };
  assert.equal(drive(0), null);
  assert.equal(drive(0.1), "collision");
  assert.throws(() => createEnvironment({ ...config, uncertainty: -1 }), /uncertainty/);
});

test("live playback requires the same map and vehicle, frozen playback stays independent", () => {
  const cells = Array.from({ length: 24 * 16 }, (_, i) => ({
    col: i % 24, row: Math.floor(i / 24), state: "clear", cost: 1,
  }));
  const snapshot = { session: "one", epoch: 1, revision: 3, time: 100, scale: "validated",
    resolution: 0.5, cells, actors: [] };
  const scenario = mapScenario(snapshot, { bounds: { xmin: 0, xmax: 12, ymin: 0, ymax: 8 },
    revision: 3, vehicle: course.vehicle, start: { x: 2, y: 4, heading: Math.PI / 2 }, goals: course.goals });
  const plan = simulateMission(scenario);
  const live = createPlayback(plan, { live: true });
  assert.equal(live.step(snapshot).state, "running");
  const paused = live.pause();
  assert.equal(paused.state, "paused");
  assert.equal(live.step(snapshot).index, paused.index);
  live.resume();
  assert.equal(live.step(snapshot).index, paused.index + 1);
  const stale = live.step({ ...snapshot, revision: 4 });
  assert.equal(stale.state, "stale");
  live.resume();
  assert.equal(live.step(snapshot).index, stale.index, "a stale plan must be rebuilt");
  assert.equal(createPlayback(plan, { live: true }).step({ ...snapshot, scale: "lost" }).state, "stale");
  assert.equal(createPlayback(plan, { live: true }).step(snapshot, { ...DEFAULT_VEHICLE, width: 0.5 }).state, "stale");
  const frozen = createPlayback(plan);
  const result = plan.steps.reduce(() => frozen.step({ ...snapshot, scale: "lost" }), null);
  assert.equal(result.state, "arrived");
  assert.equal(result.index, plan.steps.length);
  assert.equal(frozen.step().index, result.index);
});
