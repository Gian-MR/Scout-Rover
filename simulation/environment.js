import { canOccupy, containsPoint, distance, rayInterval } from "./geometry.js";
import { DEFAULT_VEHICLE, driveTargets, moveAlongArc, validateVehicle, wrapAngle } from "./vehicle.js";

export const STEP_SECONDS = 0.05;
export const GOAL_RADIUS = 0.3;
export const STOPPED_SPEED = 0.06;

export function createEnvironment({ world, vehicle = DEFAULT_VEHICLE, maxSteps = 2400, uncertainty = 0 }) {
  const bounds = { left: 0, top: 0, right: world.width, bottom: world.height };
  world = { width: bounds.right, height: bounds.bottom };
  vehicle = validateVehicle(vehicle);
  if (!Number.isFinite(uncertainty) || uncertainty < 0) throw new RangeError("Invalid position uncertainty");
  const footprint = { length: vehicle.length + 2 * uncertainty, width: vehicle.width + 2 * uncertainty };
  if (![world.width, world.height].every((value) => Number.isFinite(value) && value > 0) ||
    !Number.isSafeInteger(maxSteps) || maxSteps <= 0) {
    throw new RangeError("Provide positive world dimensions and a positive integer step limit.");
  }

  let state, goal, obstacles, outcome, steps;

  function observe() {
    const obstacleDistances = Array.from({ length: 8 }, (_, i) => {
      const angle = state.heading + i * Math.PI / 4;
      const dx = Math.cos(angle), dy = Math.sin(angle);
      let range = rayInterval(state, dx, dy, bounds)[1];
      for (const obstacle of obstacles) {
        const hit = rayInterval(state, dx, dy, obstacle);
        if (hit && hit[0] >= 0) range = Math.min(range, hit[0]);
      }
      return range;
    });
    return {
      ...state,
      goalDistance: distance(state, goal),
      goalBearing: wrapAngle(Math.atan2(goal.y - state.y, goal.x - state.x) - state.heading),
      obstacleDistances,
    };
  }

  function reset(scenario) {
    const { start, goal: target, obstacles: fixed = [], transient = [] } = scenario;
    const barriers = [...fixed, ...transient];
    const validRect = (rect) =>
      [rect.left, rect.right, rect.top, rect.bottom].every(Number.isFinite) &&
      rect.left < rect.right && rect.top < rect.bottom &&
      containsPoint(bounds, rect.left, rect.top) && containsPoint(bounds, rect.right, rect.bottom);
    if (!barriers.every(validRect) || ![start.x, start.y, start.heading, target.x, target.y].every(Number.isFinite) ||
      !canOccupy(start, world, footprint, barriers) || !containsPoint(bounds, target.x, target.y) ||
      barriers.some((rect) => containsPoint(rect, target.x, target.y))) {
      throw new RangeError("Start, goal and obstacles must fit inside the course without overlaps at the start or goal.");
    }
    state = { x: start.x, y: start.y, heading: wrapAngle(start.heading), speed: 0, steering: 0 };
    goal = { x: target.x, y: target.y };
    obstacles = barriers.map((rect) => ({ ...rect }));
    steps = 0;
    outcome = null;
    return observe();
  }

  function step(action) {
    if (!state || outcome) throw new Error("Reset the environment before starting another episode.");
    const before = distance(state, goal);
    const command = driveTargets(action, vehicle);
    const previousSpeed = state.speed;
    const reversing = previousSpeed * command.speed < 0;
    const desiredSpeed = reversing ? 0 : command.speed;
    const rate = Math.abs(desiredSpeed) < Math.abs(previousSpeed) ? vehicle.braking : vehicle.acceleration;
    const speedChange = desiredSpeed - previousSpeed;
    const rampTime = Math.min(STEP_SECONDS, Math.abs(speedChange) / rate);
    const speed = previousSpeed + Math.sign(speedChange) * rate * rampTime;
    const travel = (previousSpeed + speed) * rampTime / 2 + speed * (STEP_SECONDS - rampTime);

    // Sample the swept body even when a full tick would land beyond a thin obstacle.
    const yaw = Math.abs(travel * Math.tan(command.steering) / vehicle.wheelbase);
    const samples = Math.max(1, Math.ceil(Math.abs(travel) / 0.02), Math.ceil(yaw / 0.025));
    const start = state;
    let pose = start;
    for (let i = 1; i <= samples; i++) {
      const next = moveAlongArc(start, travel * i / samples, command.steering, vehicle.wheelbase);
      if (!canOccupy(next, world, footprint, obstacles)) {
        outcome = "collision";
        break;
      }
      pose = next;
    }
    state = { x: pose.x, y: pose.y, heading: pose.heading, speed: outcome ? 0 : speed, steering: command.steering };
    steps++;
    const observation = observe();
    if (!outcome && observation.goalDistance <= GOAL_RADIUS && Math.abs(state.speed) <= STOPPED_SPEED) {
      outcome = "arrived";
    }
    if (!outcome && steps >= maxSteps) outcome = "timeout";

    const progress = before - observation.goalDistance;
    const reward = progress - 0.01 + (outcome === "arrived" ? 5 : outcome === "collision" ? -5 : 0);
    return {
      observation,
      reward,
      terminated: outcome === "arrived" || outcome === "collision",
      truncated: outcome === "timeout",
      info: { outcome, steps, elapsed: steps * STEP_SECONDS },
    };
  }

  return { reset, step };
}
