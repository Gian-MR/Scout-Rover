import { planGroundRoute } from "./cost-route.js";
import { planRoute } from "./plan-route.js";
import { containsPoint, distance, expandRect, rayInterval } from "./geometry.js";
import { GOAL_RADIUS, STOPPED_SPEED } from "./environment.js";
import { clamp, radians, wrapAngle } from "./vehicle.js";

const cellSize = 0.5;
const center = (cell) => ({ x: (cell.x + 0.5) * cellSize, y: (cell.y + 0.5) * cellSize });
const cellAt = (point) => ({ x: Math.floor(point.x / cellSize), y: Math.floor(point.y / cellSize) });

export function planWaypoints(course) {
  if (course.costs) return planGroundRoute(course);
  const { world, vehicle, start, goal, obstacles } = course;
  const margin = Math.hypot(vehicle.length, vehicle.width) / 2 + 0.12;
  const expanded = obstacles.map((rect) => expandRect(rect, margin));
  const isClear = ({ x, y }) => x >= margin && x <= world.width - margin &&
    y >= margin && y <= world.height - margin && !expanded.some((rect) => containsPoint(rect, x, y));
  const clearSegment = (a, b) => isClear(b) && expanded.every((rect) => {
    const hit = rayInterval(a, b.x - a.x, b.y - a.y, rect);
    return !hit || hit[0] > 1 || hit[1] < 0;
  });
  if (clearSegment(start, goal)) return [start, goal];
  if (!isClear(goal)) return [];

  const cells = planRoute({
    rover: cellAt(start),
    target: cellAt(goal),
    cols: Math.ceil(world.width / cellSize),
    rows: Math.ceil(world.height / cellSize),
    blocked: (x, y) => !isClear(center({ x, y })),
  });
  if (!cells.length) return [];
  const points = [start, ...cells.slice(1, -1).map(center), goal];
  const route = [start];
  let current = 0;
  while (current < points.length - 1) {
    let next = points.length - 1;
    while (next > current && !clearSegment(points[current], points[next])) next--;
    if (next === current) return [];
    route.push(points[next]);
    current = next;
  }
  return route;
}

// A baseline to test the world and compare future learned policies against.
export function createWaypointDriver(route, vehicle) {
  let waypoint = 1;
  let direction = null;
  let stopping = false;
  const maxSteering = radians(vehicle.maxSteering);

  return (state) => {
    const goal = route.at(-1);
    const goalDistance = distance(state, goal);
    if (goalDistance <= GOAL_RADIUS * 0.85) stopping = true;
    if (stopping && (goalDistance <= GOAL_RADIUS || Math.abs(state.speed) > STOPPED_SPEED)) {
      return { steering: 0, throttle: 0 };
    }
    stopping = false;

    while (waypoint < route.length - 1 && distance(state, route[waypoint]) < 0.35) {
      waypoint++;
      direction = null;
    }
    const next = route[waypoint];
    const bearing = wrapAngle(Math.atan2(next.y - state.y, next.x - state.x) - state.heading);
    if (direction === null || Math.abs(state.speed) < 0.08) {
      direction = Math.abs(bearing) > Math.PI / 2 ? -1 : 1;
    }
    const error = direction === 1 ? bearing : wrapAngle(bearing - Math.PI);
    const steering = clamp(direction * 1.6 * error / maxSteering, -1, 1);
    const speedLimit = direction === 1 ? vehicle.maxSpeed : vehicle.reverseSpeed;
    const turnSpeed = 1.8 - 1.1 * Math.abs(steering);
    const brakingSpeed = Math.sqrt(2 * vehicle.braking * Math.max(0, goalDistance - GOAL_RADIUS * 0.65));
    return { steering, throttle: direction * Math.min(speedLimit, turnSpeed, brakingSpeed) / speedLimit };
  };
}
