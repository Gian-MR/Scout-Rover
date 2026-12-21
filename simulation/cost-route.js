import { containsPoint, distance, expandRect, rayInterval } from "./geometry.js";
import { planCostRoute } from "./plan-route.js";

// Charge each traversed cell for the actual length of centerline inside it.
// This is shared by the direct shortcut, route smoothing and comparison tests.
function integrate({ costs, cols, rows, resolution }, a, b) {
  const cuts = [0, 1];
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[a.x, b.x], [a.y, b.y]]) {
    const end = Math.max(p, q);
    for (let i = Math.floor(Math.min(p, q) / resolution) + 1; i * resolution < end; i++) {
      cuts.push((i * resolution - p) / (q - p));
    }
  }
  cuts.sort((a, b) => a - b);
  let cost = 0;
  for (let i = 1; i < cuts.length; i++) {
    const length = cuts[i] - cuts[i - 1];
    if (length <= 0) continue;
    const t = (cuts[i] + cuts[i - 1]) / 2;
    const x = Math.floor((a.x + dx * t) / resolution);
    const y = Math.floor((a.y + dy * t) / resolution);
    const weight = costs[y * cols + x];
    if (x < 0 || x >= cols || y < 0 || y >= rows || !Number.isFinite(weight) || weight < 1) return Infinity;
    cost += weight * length;
  }
  return cost * Math.hypot(dx, dy);
}

function geometry(course) {
  const { vehicle, uncertainty, world, obstacles, transient } = course;
  const margin = Math.hypot(vehicle.length + 2 * uncertainty, vehicle.width + 2 * uncertainty) / 2;
  const expanded = [...obstacles, ...transient].map((rect) => expandRect(rect, margin));
  const inside = (x, y) => x >= margin && y >= margin && x <= world.width - margin && y <= world.height - margin;
  const available = (x, y) => inside(x, y) && !expanded.some((rect) => containsPoint(rect, x, y));
  function segment(a, b) {
    if (!inside(a.x, a.y) || !inside(b.x, b.y)) return Infinity;
    for (const rect of expanded) {
      const hit = rayInterval(a, b.x - a.x, b.y - a.y, rect);
      if (hit && hit[0] <= 1 && hit[1] >= 0) return Infinity;
    }
    return integrate(course, a, b);
  }
  return { available, segment, inside, expanded };
}

export function routeCost(course, path) {
  if (path.length < 2) return Infinity;
  const { segment } = geometry(course);
  let sum = 0;
  for (let i = 1; i < path.length; i++) sum += segment(path[i - 1], path[i]);
  return sum;
}

export function planGroundRoute(course) {
  const { cols, rows, resolution, costs, start, goal } = course;
  const { available, segment, inside, expanded } = geometry(course);
  if (!goal || !available(start.x, start.y) || !available(goal.x, goal.y)) return [];
  const direct = segment(start, goal);
  if (direct <= distance(start, goal) + 1e-9) return [start, goal];
  const cell = (p) => ({ x: Math.floor(p.x / resolution), y: Math.floor(p.y / resolution) });
  const center = (i) => (i + 0.5) * resolution;
  const safe = costs.map((value, i) => value && inside(center(i % cols), center(Math.floor(i / cols))) ? value : null);
  // Rasterize each clearance rectangle into row spans. Sparse, fragmented
  // maps would otherwise test every cell against every unknown rectangle.
  const first = (v) => Math.max(0, Math.ceil(v / resolution - 0.5 - 1e-9));
  const last = (v, size) => Math.min(size, Math.floor(v / resolution - 0.5 + 1e-9) + 1);
  for (const rect of expanded) {
    const left = first(rect.left), right = last(rect.right, cols);
    const bottom = last(rect.bottom, rows);
    for (let y = first(rect.top); y < bottom; y++) safe.fill(null, y * cols + left, y * cols + right);
  }
  const path = planCostRoute({ rover: cell(start), target: cell(goal), cols, rows, costs: safe });
  const fallback = Number.isFinite(direct) ? [start, goal] : [];
  if (!path.length) return fallback;
  const points = [start, ...path.map(({ x, y }) => ({ x: center(x), y: center(y) })), goal];
  const sums = [0];
  for (let i = 1; i < points.length; i++) {
    const cost = segment(points[i - 1], points[i]);
    if (!Number.isFinite(cost)) return fallback;
    sums.push(sums[i - 1] + cost);
  }
  const route = [start];
  let index = 0;
  while (index < points.length - 1) {
    let next = points.length - 1;
    while (next > index + 1 && segment(points[index], points[next]) > sums[next] - sums[index] + 1e-9) next--;
    route.push(points[next]);
    index = next;
  }
  return direct <= routeCost(course, route) ? fallback : route;
}
