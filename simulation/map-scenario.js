import { canOccupy, containsPoint } from "./geometry.js";
import { validateVehicle, wrapAngle } from "./vehicle.js";

const freeze = Object.freeze;
const finite = Number.isFinite;

// Ground headings are clockwise from north. Simulation angles start at east,
// with positive y down. Keep an absent heading absent on point-only goals.
export function toSimulation({ x, y, heading }, bounds) {
  const point = { x: x - bounds.xmin, y: bounds.ymax - y };
  if (finite(heading)) point.heading = wrapAngle(heading - Math.PI / 2);
  return point;
}

export function toGround({ x, y, heading }, bounds) {
  const point = { x: x + bounds.xmin, y: bounds.ymax - y };
  if (finite(heading)) point.heading = wrapAngle(heading + Math.PI / 2);
  return point;
}

// Merge adjacent horizontal runs, joining identical spans on following rows.
// The result covers the unavailable cells exactly, before vehicle clearance.
function unavailable(costs, cols, rows, resolution) {
  const rectangles = [];
  let previous = new Map();
  for (let row = 0; row < rows; row++) {
    const current = new Map();
    let col = 0;
    while (col < cols) {
      if (costs[row * cols + col] !== null) {
        col++;
        continue;
      }
      const first = col;
      while (col < cols && costs[row * cols + col] === null) col++;
      const key = first + "," + col;
      const rect = previous.get(key) ?? { left: first * resolution, top: row * resolution, right: col * resolution };
      rect.bottom = (row + 1) * resolution;
      if (!previous.has(key)) rectangles.push(rect);
      current.set(key, rect);
    }
    previous = current;
  }
  return freeze(rectangles.map(freeze));
}

function reserveActors(actors, bounds, world, seconds) {
  const regions = [];
  for (const actor of actors) {
    const { x, y, vx = 0, vy = 0, radius, uncertainty = 0 } = actor;
    if (![x, y, vx, vy, radius, uncertainty].every(finite) || radius <= 0 || uncertainty < 0) {
      throw new Error("Invalid actor footprint");
    }
    const start = toSimulation(actor, bounds);
    const end = toSimulation({ x: x + vx * seconds, y: y + vy * seconds }, bounds);
    const margin = radius + uncertainty;
    const left = Math.max(0, Math.min(start.x, end.x) - margin);
    const right = Math.min(world.width, Math.max(start.x, end.x) + margin);
    const top = Math.max(0, Math.min(start.y, end.y) - margin);
    const bottom = Math.min(world.height, Math.max(start.y, end.y) + margin);
    if (left < right && top < bottom) regions.push(freeze({ left, right, top, bottom }));
  }
  return freeze(regions);
}

export function scenarioCurrent(plan, snapshot, vehicle) {
  if (vehicle && ((vehicle.version ?? null) !== plan.vehicleVersion ||
      Object.keys(plan.vehicle).some((key) => vehicle[key] !== plan.vehicle[key]))) return false;
  return snapshot?.scale === "validated" && ["session", "epoch", "revision", "time", "resolution", "limitsKey"]
    .every((key) => plan[key] === snapshot[key]);
}

export function mapScenario(snapshot, { bounds, start, goals, revision, uncertainty = 0, vehicle, horizon = 1 }) {
  const { session, epoch, time, resolution, scale, cells, actors = [] } = snapshot;
  if (scale !== "validated") throw new Error("A validated scale is required");
  if (!session || !Number.isSafeInteger(epoch) || epoch < 0 || !finite(time) ||
      !Number.isSafeInteger(revision) || revision < 0 || revision !== snapshot.revision) {
    throw new Error("Invalid or stale map revision");
  }
  if (!finite(start?.heading)) throw new Error("Missing start heading");
  if (!Array.isArray(goals) || !goals.length) throw new Error("Choose at least one waypoint");
  if (!finite(uncertainty) || uncertainty < 0 || !finite(horizon) || horizon <= 0) {
    throw new Error("Invalid uncertainty or prediction horizon");
  }
  const { xmin, xmax, ymin, ymax } = bounds;
  const edges = [xmin, xmax, ymin, ymax].map((v) => v / resolution);
  if (!finite(resolution) || resolution <= 0 || ![xmin, xmax, ymin, ymax].every(finite) ||
      edges.some((v) => !Number.isSafeInteger(Math.round(v)) || Math.abs(v - Math.round(v)) > 1e-7)) {
    throw new Error("Map bounds must follow the cell edges");
  }
  const [west, east, south, north] = edges.map(Math.round);
  const cols = east - west, rows = north - south;
  if (cols <= 0 || rows <= 0 || rows * cols > 1000000) throw new Error("Invalid or excessive map bounds");
  const world = freeze({ width: cols * resolution, height: rows * resolution });
  const costs = Array(cols * rows).fill(null);
  const seen = new Set();
  for (const { col, row, state, cost } of cells) {
    if (!Number.isSafeInteger(col) || !Number.isSafeInteger(row)) throw new Error("Invalid map cell");
    if (col < west || col >= east || row < south || row >= north) continue;
    const index = (north - 1 - row) * cols + col - west;
    if (seen.has(index)) throw new Error("Duplicate map cell");
    seen.add(index);
    if (state === "clear" && finite(cost) && cost >= 1) costs[index] = cost;
  }
  const obstacles = unavailable(costs, cols, rows, resolution);
  const transient = reserveActors(actors, bounds, world, horizon);
  const barriers = [...obstacles, ...transient];
  const body = freeze(validateVehicle(vehicle));
  const vehicleVersion = vehicle.version ?? null;
  if (vehicleVersion !== null && !Number.isSafeInteger(vehicleVersion) && typeof vehicleVersion !== "string") {
    throw new Error("Invalid vehicle version");
  }
  const pose = freeze(toSimulation(start, bounds));
  const footprint = { length: body.length + 2 * uncertainty, width: body.width + 2 * uncertainty };
  if (![start.x, start.y].every(finite) || !canOccupy(pose, world, footprint, barriers)) {
    throw new Error("Insufficient clear space at the start");
  }
  const waypoints = goals.map((goal, index) => {
    const point = toSimulation(goal, bounds);
    if (![goal.x, goal.y].every(finite) || point.x <= 0 || point.x >= world.width ||
        point.y <= 0 || point.y >= world.height || barriers.some((rect) => containsPoint(rect, point.x, point.y))) {
      throw new Error("Unavailable waypoint " + (index + 1));
    }
    return freeze(point);
  });
  return freeze({ session, epoch, revision, time, resolution, scale, bounds: freeze({ xmin, xmax, ymin, ymax }),
    cols, rows, costs: freeze(costs), world, obstacles, transient, uncertainty, horizon,
    limitsKey: snapshot.limitsKey, start: pose, goals: freeze(waypoints), vehicle: body, vehicleVersion });
}
