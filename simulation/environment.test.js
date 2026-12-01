import assert from "node:assert/strict";
import { test } from "node:test";
import { createEnvironment, STEP_SECONDS } from "./environment.js";
import { DEFAULT_VEHICLE, validateVehicle } from "./vehicle.js";
import { createWaypointDriver, planWaypoints } from "./waypoint-driver.js";
import { COURSE, HOME } from "./course-view.js";

const world = { width: 20, height: 12 };
const start = { x: 4, y: 6, heading: 0 };
const goal = { x: 15, y: 6 };

test("vehicle tuning changes acceleration, steering, and braking", () => {
  const vehicle = { ...DEFAULT_VEHICLE, acceleration: 4, braking: 1, maxSteering: 20 };
  const env = createEnvironment({ world, vehicle });
  env.reset({ start, goal });
  const moving = env.step({ throttle: 1, steering: 1 }).observation;
  assert.equal(moving.speed, 4 * STEP_SECONDS);
  assert.ok(moving.x > start.x && moving.y > start.y && moving.heading > 0);
  assert.ok(Math.abs(moving.steering - Math.PI / 9) < 1e-12);
  const braking = env.step({ throttle: -1, steering: 0 }).observation;
  assert.ok(Math.abs(braking.speed - (moving.speed - STEP_SECONDS)) < 1e-12);
  assert.throws(() => validateVehicle({ ...vehicle, wheelbase: vehicle.length + 0.1 }), /Wheelbase/);
});

test("a high-speed tick cannot skip a thin obstacle, and a reset replays identically", () => {
  const vehicle = { ...DEFAULT_VEHICLE, acceleration: 30, maxSpeed: 40 };
  const obstacles = [{ left: 8, top: 5, right: 8.02, bottom: 7 }];
  const env = createEnvironment({ world, vehicle });
  const run = () => {
    const initial = env.reset({ start, goal, obstacles });
    assert.equal(initial.obstacleDistances[0], 4);
    let result;
    do result = env.step({ throttle: 1, steering: 0 }); while (!result.terminated && !result.truncated);
    return result;
  };
  const first = run();
  assert.equal(first.info.outcome, "collision");
  assert.ok(first.observation.x < 8 - vehicle.length / 2);
  assert.ok(first.reward < 0);
  assert.throws(() => env.step({ steering: 0, throttle: 0 }), /Reset/);
  assert.deepEqual(run(), first);
});

test("an idle episode truncates, then a new layout can be reset", () => {
  const env = createEnvironment({ world, maxSteps: 1 });
  env.reset({ start, goal });
  const result = env.step({ steering: 0, throttle: 0 });
  assert.equal(result.truncated, true);
  assert.equal(result.terminated, false);
  assert.equal(result.info.outcome, "timeout");
  assert.equal(env.reset({ start, goal: { x: 7, y: 6 } }).goalDistance, 3);
});

test("the baseline detours around a custom wall and stops at the goal", () => {
  const vehicle = DEFAULT_VEHICLE;
  const scenario = {
    world: COURSE, vehicle, start: HOME, goal: { x: 10.25, y: 7.75 },
    obstacles: [{ left: 8, top: 5, right: 9, bottom: 10 }],
  };
  const route = planWaypoints(scenario);
  assert.ok(route.length > 2);
  const env = createEnvironment(scenario);
  const driver = createWaypointDriver(route, vehicle);
  let state = env.reset(scenario);
  let result;
  do {
    result = env.step(driver(state));
    state = result.observation;
  } while (!result.terminated && !result.truncated);
  assert.equal(result.info.outcome, "arrived");
  assert.ok(state.goalDistance <= 0.3);
  assert.ok(Math.abs(state.speed) <= 0.06);
});

test("the baseline can reverse and stop on a nearby goal", () => {
  const vehicle = DEFAULT_VEHICLE;
  const scenario = { world: COURSE, vehicle, start: HOME, goal: { x: 5.75, y: 8.25 } };
  const env = createEnvironment({ ...scenario, maxSteps: 120 });
  const driver = createWaypointDriver(planWaypoints({ ...scenario, obstacles: [] }), vehicle);
  let state = env.reset(scenario);
  assert.ok(driver(state).throttle < 0);
  let result;
  do {
    result = env.step(driver(state));
    state = result.observation;
  } while (!result.terminated && !result.truncated);
  assert.equal(result.info.outcome, "arrived");
});
