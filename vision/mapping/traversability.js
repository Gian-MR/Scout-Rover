const unknown = (reason) => ({ state: "unknown", cost: Infinity, reason });
const blocked = (reason) => ({ state: "blocked", cost: Infinity, reason });

// Grades are degrees and vertical discontinuities are metres. Only flat,
// continuous, supported surfaces can be assessed without vehicle limits.
export function traversal(cell, limits = {}) {
  if (cell?.blocked || cell?.hazard) return blocked("Obstacle");
  if (!cell?.support || cell.visible === false || cell.occluded || cell.reflection || cell.shadow ||
      cell.ambiguousHeight || cell.selected || cell.actor || !Number.isFinite(cell.confidence) ||
      cell.confidence < 0.8 || cell.confidence > 1) return unknown("Insufficient ground evidence");
  const { step, slope, surface } = cell;
  if (!Number.isFinite(slope) || Math.abs(slope) >= 90 || !Number.isFinite(step) || step < 0) {
    return unknown("Incomplete geometry");
  }
  const smooth = ["floor", "pavement", "road"].includes(surface);
  if (!smooth && !["grass", "gravel"].includes(surface)) return unknown("Unsupported surface");
  if (step > 0 || slope !== 0 || !smooth) {
    if (!Number.isFinite(limits.clearance) || limits.clearance <= 0 ||
        !Number.isFinite(limits.maxSlope) || limits.maxSlope <= 0 || limits.maxSlope >= 90) {
      return unknown("Missing vehicle limits");
    }
    if (step >= limits.clearance || Math.abs(slope) > limits.maxSlope) return blocked("Exceeds vehicle limits");
  }
  const cost = smooth ? 1 : limits.surfaces?.[surface];
  if (!Number.isFinite(cost) || (!smooth && cost <= 1)) return unknown("Unverified surface");
  return { state: "clear", cost };
}
