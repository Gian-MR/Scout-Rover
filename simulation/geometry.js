export const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

export function containsPoint(rect, x, y) {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

export function expandRect(rect, margin) {
  return {
    left: rect.left - margin,
    right: rect.right + margin,
    top: rect.top - margin,
    bottom: rect.bottom + margin,
  };
}

// Separating-axis test between the rover's rotated body and an axis-aligned obstacle.
export function overlapsObstacle(pose, vehicle, rect) {
  const forwardX = Math.cos(pose.heading), forwardY = Math.sin(pose.heading);
  const length = vehicle.length / 2, width = vehicle.width / 2;
  const rx = (rect.right - rect.left) / 2, ry = (rect.bottom - rect.top) / 2;
  const dx = (rect.left + rect.right) / 2 - pose.x;
  const dy = (rect.top + rect.bottom) / 2 - pose.y;
  const cos = Math.abs(forwardX), sin = Math.abs(forwardY);
  return Math.abs(dx) <= rx + length * cos + width * sin &&
    Math.abs(dy) <= ry + length * sin + width * cos &&
    Math.abs(dx * forwardX + dy * forwardY) <= length + rx * cos + ry * sin &&
    Math.abs(-dx * forwardY + dy * forwardX) <= width + rx * sin + ry * cos;
}

export function canOccupy(pose, world, vehicle, obstacles) {
  const cos = Math.abs(Math.cos(pose.heading)), sin = Math.abs(Math.sin(pose.heading));
  const x = (vehicle.length * cos + vehicle.width * sin) / 2;
  const y = (vehicle.length * sin + vehicle.width * cos) / 2;
  return pose.x - x >= 0 && pose.x + x <= world.width &&
    pose.y - y >= 0 && pose.y + y <= world.height &&
    !obstacles.some((rect) => overlapsObstacle(pose, vehicle, rect));
}

export function rayInterval(origin, dx, dy, rect) {
  let near = -Infinity, far = Infinity;
  for (const [value, direction, min, max] of [
    [origin.x, dx, rect.left, rect.right],
    [origin.y, dy, rect.top, rect.bottom],
  ]) {
    if (Math.abs(direction) < 1e-12) {
      if (value < min || value > max) return null;
      continue;
    }
    const a = (min - value) / direction, b = (max - value) / direction;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
    if (near > far) return null;
  }
  return [near, far];
}
