// Upright source pixels. Inspect several columns around a visible hub.
// A continuing shadow, clipped edge or missing tire leaves the contact unknown.
export function tireContact({ width, height, mask }, { x, y, radius, hidden }) {
  if (hidden || !Number.isFinite(radius) || radius < 3 || radius > Math.min(width, height) ||
      mask.length !== width * height || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const center = Math.round(x), row = Math.round(y);
  const margin = Math.max(1, Math.round(radius * 0.35));
  if (center - margin < 0 || center + margin >= width || row < 0 || row >= height) return null;
  const edges = [];
  for (let col = center - margin; col <= center + margin; col++) {
    let end = row;
    while (end < height && end - row <= radius * 1.4 && mask[end * width + col] === 1) end++;
    if (end + 1 >= height || mask[(end + 1) * width + col] ||
        end - row < 0.65 * radius || end - row > 1.4 * radius) continue;
    edges.push(end - 0.5);
  }
  if (edges.length < (2 * margin + 1) * 0.7) return null;
  edges.sort((a, b) => a - b);
  if (edges.at(-1) - edges[0] > radius * 0.4) return null;
  return { x, y: edges[Math.floor(edges.length / 2)] };
}

const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
function center(points) {
  return { x: points.reduce((n, p) => n + p.x, 0) / points.length,
    y: points.reduce((n, p) => n + p.y, 0) / points.length };
}

// Least squares rigid alignment from wheel coordinates to observed contacts.
// Fit both left/right orderings because image winding can reverse. Never use
// velocity to decide which axle is the front.
function fit(points, halfTrack, halfBase) {
  const pairs = points.flatMap((point, i) => point ? [{
    x: i === 0 || i === 3 ? -halfTrack : halfTrack,
    y: i < 2 ? halfBase : -halfBase, point,
  }] : []);
  const local = center(pairs);
  const world = center(pairs.map((p) => p.point));
  let best = null;
  for (const sign of [1, -1]) {
    let dot = 0, cross = 0;
    for (const { x, y, point } of pairs) {
      const dx = sign * (x - local.x), dy = y - local.y;
      const u = point.x - world.x, v = point.y - world.y;
      dot += dx*u + dy*v;
      cross += dy*u - dx*v;
    }
    const axis = Math.atan2(cross, dot);
    const cos = Math.cos(axis), sin = Math.sin(axis);
    const x = world.x - sign * local.x * cos - local.y * sin;
    const y = world.y + sign * local.x * sin - local.y * cos;
    const residual = Math.max(...pairs.map((p) => distance(p.point, {
      x: x + sign * p.x * cos + p.y * sin, y: y - sign * p.x * sin + p.y * cos,
    })));
    if (!best || residual < best.residual) best = { x, y, axis, residual };
  }
  return best;
}

export function groundPose({ contacts, camera, scale, vehicle, front, time, epoch, session, revision }, previous = null) {
  if (!["validated", "estimated", "unscaled"].includes(scale) || !Array.isArray(contacts) ||
      contacts.length !== 4 || !Number.isFinite(time) || !Number.isSafeInteger(epoch) || epoch < 0) return null;
  const points = contacts.map((point) => point && camera.toGround(point));
  if (points.some((p) => p && (!Number.isFinite(p.x) || !Number.isFinite(p.y)))) return null;
  const count = points.filter(Boolean).length;
  const measuredDimensions = scale === "validated" && Number.isFinite(vehicle?.track) && vehicle.track > 0 &&
    Number.isFinite(vehicle.wheelbase) && vehicle.wheelbase > 0;
  if (count < (measuredDimensions ? 3 : 4)) return null;
  const [a, b, c, d] = points;
  const track = measuredDimensions ? vehicle.track : (distance(a, b) + distance(c, d)) / 2;
  const base = measuredDimensions ? vehicle.wheelbase : (distance(a, d) + distance(b, c)) / 2;
  if (!Number.isFinite(track + base) || Math.min(track, base) <= 0) return null;
  const pose = fit(points, track / 2, base / 2);
  if (!Number.isFinite(pose.residual) || pose.residual > Math.min(track, base) * 0.15) return null;
  const heading = front === 0 ? pose.axis : front === 1 ? Math.atan2(-Math.sin(pose.axis), -Math.cos(pose.axis)) : null;
  const elapsed = (time - previous?.time) / 1000;
  const velocity = previous && previous.epoch === epoch && previous.scale === scale &&
    previous.session === session && previous.revision === revision && elapsed > 0 && elapsed <= 0.5
    ? { x: (pose.x - previous.x) / elapsed, y: (pose.y - previous.y) / elapsed } : null;
  return { ...pose, heading, time, epoch, session, revision, scale, velocity, measuredDimensions, contacts: count };
}
