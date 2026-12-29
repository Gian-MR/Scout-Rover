import { groundPose } from "../rover-tracking/ground-pose.js";
import { createProjection } from "./projection.js";

// The wheel extractor is specific to the yellow Losi 8IGHT-T 2.0. Metres.
export const losi = { track: 0.3556, wheelbase: 0.3937, wheelRadius: 0.0635 };

// Wheels and grid must come from the same pixels, in the same coordinates.
// Returns { pose } in metres from the first tile corner, y reversed, or { reason }.
export function gridPose({ grid, wheels, front, width, height, tile, vehicle, time, epoch }) {
  if (!grid?.toGrid) return { reason: "Camera lost" };
  if (wheels?.length !== 4 || wheels.some(p => !p ||
      !(p.x >= 0 && p.x < width && p.y >= 0 && p.y < height))) return { reason: "Missing wheels" };
  const projection = createProjection(grid.toGrid.flat(), grid.vertical);
  const camera = {
    toGround(pixel) {
      const p = projection.toGround(pixel, vehicle.wheelRadius / tile);
      return p && { x: tile * p.x, y: -tile * p.y };
    },
  };
  const points = wheels.map(camera.toGround);
  if (points.some(p => !p)) return { reason: "Outside plane" };
  for (let j = 0; j < 4; j++) {
    const a = points[j], b = points[(j + 1) % 4];
    const expected = j % 2 ? vehicle.wheelbase : vehicle.track;
    if (Math.abs(Math.hypot(b.x - a.x, b.y - a.y) / expected - 1) > 0.2) return { reason: "Inconsistent dimensions" };
  }
  const pose = groundPose({ camera, contacts: wheels, front, scale: "estimated", time, epoch });
  return pose ? { pose } : { reason: "Unreliable geometry" };
}
