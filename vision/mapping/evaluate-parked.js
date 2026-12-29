import { createProjection } from "./projection.js";
import { gridPose, losi } from "./rover-pose.js";

function percentile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const i = q * (sorted.length - 1), low = Math.floor(i);
  return sorted[low] + (i - low) * (sorted[Math.ceil(i)] - sorted[low]);
}

function scoreFloor(frames, landmarks, tile) {
  const byIndex = new Map(frames.map(f => [f.frame, f.grid]));
  let total = 0;
  const errors = [];
  for (const [key, marks] of Object.entries(landmarks)) {
    if (Number(key) === frames[0].frame) continue;
    const grid = byIndex.get(Number(key));
    const camera = grid?.toGrid && createProjection(grid.toGrid.flat());
    for (const [id, [x, y]] of Object.entries(marks)) {
      total++;
      const p = camera?.toGround({ x, y });
      const [u, v] = id.split(",").map(Number);
      if (p) errors.push(100 * tile * Math.hypot(p.x - u, p.y - v));
    }
  }
  return { total, scored: errors.length, medianCm: percentile(errors, 0.5), p95Cm: percentile(errors, 0.95) };
}

// Each pose uses one image. The clip median is only a repeatability reference,
// never fed back into the estimate. A shared offset cannot be measured here.
export function evaluateParked({ motion, observations, vehicle, landmarks = {} }) {
  const tile = motion.gridSeed.tileMetres;
  if (!motion.clip || motion.clip !== observations.clip || !motion.frames.length ||
      observations.samples.length !== motion.frames.length) throw new Error("Mismatched clip or sample count");
  if (![tile, vehicle.wheelRadius, vehicle.track, vehicle.wheelbase].every(v => Number.isFinite(v) && v > 0)) {
    throw new Error("Expected positive dimensions in metres");
  }
  let gap = 0, longestGap = 0;
  const failures = {};
  const rows = motion.frames.map(({ frame, grid, mediaMs, width, height }, i) => {
    const sample = observations.samples[i];
    if (!Number.isSafeInteger(frame) || frame !== sample.frame || frame <= (motion.frames[i - 1]?.frame ?? -1) ||
        !Number.isFinite(mediaMs)) throw new Error("Invalid frame sequence");
    const missing = reason => ({ frame, pose: null, reason });
    if (grid.state === "lost") return missing("Camera lost");
    if (!sample.wheels) return missing(sample.reason ?? "Missing wheels");
    const { pose, reason } = gridPose({ grid, wheels: sample.wheels, front: sample.front, width, height,
      tile, vehicle, time: mediaMs, epoch: 0 });
    return pose ? { frame, pose } : missing(reason);
  });
  for (const row of rows) {
    if (row.reason) failures[row.reason] = (failures[row.reason] ?? 0) + 1;
    gap = row.pose ? 0 : gap + 1;
    longestGap = Math.max(longestGap, gap);
  }
  const poses = rows.map(r => r.pose).filter(Boolean);
  const x = percentile(poses.map(p => p.x), 0.5), y = percentile(poses.map(p => p.y), 0.5);
  const spread = poses.map(p => 100 * Math.hypot(p.x - x, p.y - y));
  return { clip: motion.clip, scale: "estimated", rows, summary: {
    floor: scoreFloor(motion.frames, landmarks, tile), longestGap, failures,
    frames: rows.length, positions: poses.length, headings: poses.filter(p => Number.isFinite(p.heading)).length,
    medianSpreadCm: percentile(spread, 0.5), p95SpreadCm: percentile(spread, 0.95),
  } };
}

if (import.meta.main) {
  const { readFile } = await import("node:fs/promises");
  const load = async path => JSON.parse(await readFile(path, "utf8"));
  const [motionPath, wheelsPath, marksPath] = process.argv.slice(2);
  if (!wheelsPath) throw new Error("Pass motion.json, wheels.json and optionally parked-landmarks.json");
  const motion = await load(motionPath);
  const landmarks = marksPath && (await load(marksPath))[motion.clip];
  if (marksPath && !landmarks) throw new Error("Missing clip annotations");
  const report = evaluateParked({ motion, observations: await load(wheelsPath), vehicle: losi, landmarks });
  console.log(JSON.stringify(report, null, 2));
}
