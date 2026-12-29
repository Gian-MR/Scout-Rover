import { groundPose } from "../rover-tracking/ground-pose.js";
import { calibrateGround, projectFrame } from "./projection.js";

const finite = Number.isFinite;

function inside({ width, height }, p) {
  return finite(p?.x) && finite(p?.y) && p.x >= 0 && p.x < width && p.y >= 0 && p.y < height;
}

function summarize(rows) {
  const visible = rows.filter((r) => r.visible);
  const errors = visible.map((r) => r.errorMetres).filter(finite).sort((a, b) => a - b);
  const percentile = (q) => {
    if (!errors.length) return null;
    const i = q * (errors.length - 1), low = Math.floor(i);
    return errors[low] + (i - low) * (errors[Math.ceil(i)] - errors[low]);
  };
  let gap = 0, longestGapSamples = 0;
  const failures = {};
  for (const row of rows) {
    gap = row.visible && !finite(row.errorMetres) ? gap + 1 : 0;
    longestGapSamples = Math.max(longestGapSamples, gap);
    if (row.visible && row.reason) failures[row.reason] = (failures[row.reason] ?? 0) + 1;
  }
  const marked = visible.filter((r) => r.headingMarked);
  return {
    total: visible.length, hidden: rows.length - visible.length, positions: errors.length,
    medianMetres: percentile(0.5), p95Metres: percentile(0.95), longestGapSamples, failures,
    headingMarks: marked.length, headings: marked.filter((r) => finite(r.errorDegrees)).length,
    within20: marked.filter((r) => finite(r.errorDegrees) && r.errorDegrees <= 20).length,
  };
}

// Only the anchor calibration and current wheel contacts reach the estimator.
// Reference positions and headings are used exclusively after prediction.
export function evaluatePose(motion, trial, method = "adaptive") {
  if (motion.direction !== "source pixels to segment anchor pixels" ||
      !["adaptive", "orb", "flow"].includes(method)) throw new Error("Unsupported motion report or method");
  const frames = new Map(motion.frames.map((row) => [row.frame, row]));
  const anchor = frames.get(trial.anchor);
  if (frames.size !== motion.frames.length || anchor?.[method]?.state !== "anchor") {
    throw new Error("Choose a unique anchor frame for this method");
  }
  if (!trial.corners.every((p) => inside(anchor, p.pixel)) ||
      !trial.checks.every(({ a, b }) => inside(anchor, a) && inside(anchor, b))) {
    throw new Error("Calibration outside the anchor frame");
  }
  const calibration = calibrateGround(trial.corners, trial.checks);
  const scale = calibration.scale;
  let previous = null, last = -1, lastTime = -Infinity;
  const rows = trial.samples.map(({ frame, contacts, front, phase, visible = true, reference }) => {
    const source = frames.get(frame);
    const alignment = source?.[method];
    if (!alignment || !finite(source.mediaMs)) throw new Error("Missing sampled frame " + frame);
    if (frame <= last || source.mediaMs < lastTime) throw new Error("Invalid sample order");
    if (!["parked", "moving", "return"].includes(phase) || typeof visible !== "boolean" ||
        (visible && ![reference?.x, reference?.y].every(finite))) throw new Error("Invalid trial reference");
    last = frame;
    lastTime = source.mediaMs;
    const row = { phase, frame, time: lastTime, visible, pose: null, reason: null, errorMetres: null,
      headingMarked: finite(reference?.heading), errorDegrees: null };
    if (!visible) row.reason = "Hidden";
    else if (scale.state === "lost") row.reason = "Invalid scale";
    else if (alignment.state === "lost" || !alignment.toAnchor) row.reason = "Camera tracking lost";
    else if (alignment.anchor !== trial.anchor || source.width !== anchor.width || source.height !== anchor.height) {
      row.reason = "Different anchor";
    } else {
      const camera = projectFrame(calibration, alignment.toAnchor.flat());
      row.pose = groundPose({
        contacts: contacts?.map((p) => inside(source, p) ? p : null), camera, front, scale: scale.state,
        vehicle: trial.vehicle, time: lastTime, epoch: trial.anchor,
      }, previous);
      if (!row.pose) row.reason = "Unreliable footprint";
      else if (scale.state !== "validated") row.reason = "Unvalidated scale";
      else {
        row.errorMetres = Math.hypot(row.pose.x - reference.x, row.pose.y - reference.y);
        if (row.headingMarked && finite(row.pose.heading)) {
          const delta = row.pose.heading - reference.heading;
          row.errorDegrees = Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) * 180 / Math.PI;
        }
      }
    }
    previous = row.pose;
    return row;
  });
  const phases = [...new Set(rows.map((r) => r.phase))];
  const groups = Object.fromEntries(phases.map((phase) => [phase, summarize(rows.filter((r) => r.phase === phase))]));
  return { method, scale, distances: calibration.distances, profileAssisted: !!trial.vehicle, groups, rows };
}

if (import.meta.main) {
  const { readFile } = await import("node:fs/promises");
  const [motionPath, trialPath, method] = process.argv.slice(2);
  if (!trialPath) throw new Error("Pass motion.json, trial.json and optionally flow, orb or adaptive");
  const load = async (file) => JSON.parse(await readFile(file, "utf8"));
  console.log(JSON.stringify(evaluatePose(await load(motionPath), await load(trialPath), method), null, 2));
}
