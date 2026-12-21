import { createEnvironment } from "./environment.js";
import { scenarioCurrent } from "./map-scenario.js";
import { createWaypointDriver, planWaypoints } from "./waypoint-driver.js";

// Roll out the same bicycle model used by the station. Playback receives
// no commands unless every leg is feasible, including the final stop.
export function simulateMission(course) {
  const goals = course.goals ?? (course.goal ? [course.goal] : []);
  if (!goals.length) throw new Error("Choose at least one waypoint");
  const environment = createEnvironment(course);
  const legs = [], steps = [];
  let start = course.start;
  for (const [index, goal] of goals.entries()) {
    const waypoint = index + 1;
    const fail = (outcome) => ({ outcome, failedWaypoint: waypoint, steps: [], legs });
    const scenario = { ...course, start, goal, obstacles: course.obstacles ?? [] };
    const route = planWaypoints(scenario);
    if (route.length < 2) return fail("unreachable");
    const steer = createWaypointDriver(route, course.vehicle);
    let state = environment.reset(scenario);
    for (;;) {
      const action = steer(state);
      const result = environment.step(action);
      state = result.observation;
      const arrived = result.info.outcome === "arrived";
      if (result.info.outcome && !arrived) return fail(result.info.outcome);
      steps.push({ action, observation: state, waypoint, arrived });
      if (arrived) break;
    }
    legs.push({ start, goal, route, end: state });
    start = { x: state.x, y: state.y, heading: state.heading };
  }
  return { outcome: "ready", legs, steps, scenario: course.costs ? course : null };
}

export function createPlayback(plan, { live = false } = {}) {
  if (plan.outcome !== "ready" || (live && !plan.scenario)) throw new Error("A feasible mission is required");
  let state = "running", index = 0;
  const status = () => ({ state, index });
  return {
    pause() {
      if (state === "running") state = "paused";
      return status();
    },
    resume() {
      if (state === "paused") state = "running";
      return status();
    },
    step(snapshot, vehicle) {
      if (state !== "running") return status();
      if (live && !scenarioCurrent(plan.scenario, snapshot, vehicle)) {
        state = "stale";
        return status();
      }
      const next = plan.steps[index++];
      if (index === plan.steps.length) state = "arrived";
      return { ...next, ...status() };
    },
  };
}
