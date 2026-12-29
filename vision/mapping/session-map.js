import { traversal } from "./traversability.js";

const tileSize = 32;
const freeze = Object.freeze;
const finite = Number.isFinite;
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const identifier = (v) => (typeof v === "string" && v.length > 0) || Number.isSafeInteger(v);

// Pixel locations are explicitly classified as floor samples or the point
// where a barrier meets the floor. A detected object's top is never projected.
export function groundSamples(camera, { width, height }, observations) {
  if (!positive(width) || !positive(height)) throw new Error("Invalid source dimensions");
  const cells = [];
  for (const { pixel, kind, ...sample } of observations) {
    if (kind !== "ground" && kind !== "base") continue;
    if (!sample.visible || sample.occluded || sample.actor || sample.selected ||
        !finite(pixel?.x) || !finite(pixel?.y) || pixel.x < 0 || pixel.x >= width || pixel.y < 0 || pixel.y >= height) continue;
    const point = camera.toGround(pixel);
    if (point) cells.push({ ...sample, ...point, blocked: kind === "base" || !!sample.blocked });
  }
  return cells;
}

// A single vantage point contributes at most one vote per cell. Preserve
// obstacles, weaker support and adverse geometry regardless of input order.
function combine(a, b) {
  if (!a) return b;
  return {
    ...a, blocked: a.blocked || b.blocked, hazard: a.hazard || b.hazard,
    support: a.support && b.support, reflection: a.reflection || b.reflection,
    shadow: a.shadow || b.shadow, ambiguousHeight: a.ambiguousHeight || b.ambiguousHeight,
    surface: a.surface === b.surface ? a.surface : "unknown",
    confidence: Math.min(a.confidence, b.confidence), step: Math.max(a.step, b.step),
    slope: !finite(a.slope) || !finite(b.slope) ? NaN : Math.abs(a.slope) > Math.abs(b.slope) ? a.slope : b.slope,
    low: Math.min(a.low, b.low), high: Math.max(a.high, b.high),
  };
}

function observations(cells, resolution) {
  const samples = new Map();
  for (const sample of cells) {
    if (!sample.visible || sample.occluded || sample.selected || sample.actor) continue;
    if (!finite(sample.x) || !finite(sample.y)) throw new TypeError("Invalid ground point");
    const col = Math.floor(sample.x / resolution), row = Math.floor(sample.y / resolution);
    if (!Number.isSafeInteger(col) || !Number.isSafeInteger(row)) throw new TypeError("Invalid cell index");
    const key = col + "," + row;
    samples.set(key, combine(samples.get(key), {
      col, row, blocked: !!sample.blocked, support: sample.support === true,
      hazard: !!sample.hazard, reflection: !!sample.reflection, shadow: !!sample.shadow,
      ambiguousHeight: !!sample.ambiguousHeight,
      surface: typeof sample.surface === "string" ? sample.surface : "unknown",
      confidence: finite(sample.confidence) && sample.confidence <= 1 ? sample.confidence : 0,
      step: finite(sample.step) && sample.step >= 0 ? sample.step : NaN,
      slope: finite(sample.slope) ? sample.slope : NaN,
      low: finite(sample.elevation) ? sample.elevation : Infinity,
      high: finite(sample.elevation) ? sample.elevation : -Infinity,
    }));
  }
  return samples;
}

function updateBarrier(cell, sample, view, time, maxAgeMs) {
  const { votes } = cell;
  if (sample.blocked || sample.hazard) {
    cell.blocked = true;
    votes.barrier = view;
    votes.clear = null;
  } else if (cell.blocked) {
    if (traversal(sample).state !== "clear") votes.clear = null;
    else if (view !== votes.barrier) {
      if (!votes.clear || time - votes.clear.time > maxAgeMs) votes.clear = { view, time };
      else if (votes.clear.view !== view) cell.blocked = false;
    }
  }
}

// IDs come from the upstream tracker. Short dropouts retain an extrapolated
// footprint. Anonymous observations never get linked by proximity alone.
function actorsAt(frames, time, lifetime) {
  const tracks = new Map();
  for (const frame of frames.values()) {
    if (time - frame.time > 2 * lifetime) continue;
    for (const actor of frame.actors) {
      const id = actor.id ?? Symbol();
      if (actor.selected) {
        tracks.delete(id);
        continue;
      }
      const previous = tracks.get(id);
      const dt = previous ? (frame.time - previous.time) / 1000 : 0;
      const speed = (axis) => dt > 0 && dt <= lifetime / 1000 ? (actor[axis] - previous[axis]) / dt : 0;
      tracks.set(id, { ...actor, time: frame.time, vx: actor.vx ?? speed("x"), vy: actor.vy ?? speed("y") });
    }
  }
  const output = [];
  for (const actor of tracks.values()) {
    const age = time - actor.time;
    if (age > lifetime) continue;
    output.push(freeze({ ...actor, x: actor.x + age * actor.vx / 1000, y: actor.y + age * actor.vy / 1000 }));
  }
  return freeze(output);
}

// Input samples are already projected ground points or obstacle bases.
// Missing cells are unknown. A camera frustum never implies free space.
export function createSessionMap({ session, epoch, resolution = 0.1, scale = "unscaled", maxAgeMs = 3000,
  actorAgeMs = 750, maxFrames = 1000, maxSamples = 250000 }) {
  if (typeof session !== "string" || !session || !Number.isSafeInteger(epoch) || epoch < 0 ||
      !finite(resolution) || resolution <= 0 || !finite(maxAgeMs) || maxAgeMs <= 0 ||
      !finite(actorAgeMs) || actorAgeMs <= 0 || !positive(maxFrames) || !positive(maxSamples) ||
      !["unscaled", "estimated", "validated"].includes(scale)) throw new TypeError("Invalid map configuration");
  const frames = new Map(), tiles = new Map();
  let revision = 0, last = null, count = 0;

  function prepare(frame, replaced = 0) {
    const { id, time, view, cells, actors = [] } = frame;
    if (!Array.isArray(cells) || !Array.isArray(actors)) throw new TypeError("Invalid map samples");
    const size = cells.length + actors.length;
    if (count - replaced + size > maxSamples) throw new RangeError("Map sample capacity reached");
    for (const actor of actors) {
      if ((actor.id != null && !identifier(actor.id)) ||
          ![actor.x, actor.y, actor.radius, actor.vx ?? 0, actor.vy ?? 0, actor.uncertainty ?? 0].every(finite) ||
          actor.radius <= 0 || actor.uncertainty < 0) throw new TypeError("Invalid actor observation");
    }
    return { id: { ...id }, time, view, size, samples: observations(cells, resolution), actors: structuredClone(actors) };
  }

  function fuse({ samples, view, time }) {
    for (const [key, sample] of samples) {
      const { col, row, low, high } = sample;
      const tile = Math.floor(col / tileSize) + "," + Math.floor(row / tileSize);
      if (!tiles.has(tile)) tiles.set(tile, new Map());
      const entries = tiles.get(tile);
      const cell = entries.get(key) ?? { col, row, votes: { views: new Set() }, surfaces: Object.create(null), blocked: false };
      updateBarrier(cell, sample, view, time, maxAgeMs);
      if (!cell.votes.views.has(view)) {
        cell.votes.views.add(view);
        cell.surfaces[sample.surface] = (cell.surfaces[sample.surface] ?? 0) + 1;
        if (finite(low)) cell.low = Math.min(cell.low ?? Infinity, low);
        if (finite(high)) cell.high = Math.max(cell.high ?? -Infinity, high);
      }
      Object.assign(cell, { view, lastSeen: time, surface: sample.surface, support: sample.support,
        reflection: sample.reflection, shadow: sample.shadow, ambiguousHeight: sample.ambiguousHeight,
        step: sample.step, slope: sample.slope, confidence: sample.confidence });
      entries.set(key, cell);
    }
  }

  return {
    add(frame) {
      if (scale === "lost") throw new Error("Lost alignment. Start a new segment.");
      const { id, time, view } = frame;
      if (id.session !== session || id.epoch !== epoch) throw new Error("Mismatched map session or epoch");
      if (last && last.id.source !== id.source) throw new Error("Mismatched frame source");
      if (!finite(time) || !Number.isSafeInteger(id.sequence) || id.sequence < 0 || !identifier(view) ||
          (last && (time < last.time || id.sequence <= last.id.sequence))) throw new Error("Invalid frame order");
      if (frames.size >= maxFrames) throw new RangeError("Map keyframe capacity reached");
      const copy = prepare(frame);
      fuse(copy);
      frames.set(id.sequence, copy);
      count += copy.size;
      last = copy;
      revision++;
    },
    correct(expected, sequence, cells, actors) {
      if (revision !== expected || !frames.has(sequence)) throw new Error("Unknown map revision or frame");
      const old = frames.get(sequence);
      const corrected = prepare({ ...old, cells, actors: actors ?? old.actors }, old.size);
      frames.set(sequence, corrected);
      if (last === old) last = corrected;
      count += corrected.size - old.size;
      // Replaying retained keyframes also repairs votes across tile boundaries.
      tiles.clear();
      for (const frame of frames.values()) fuse(frame);
      revision++;
    },
    lose() {
      scale = "lost";
      revision++;
    },
    snapshot(time, limits) {
      if (!finite(time) || (last && time < last.time)) throw new Error("Invalid snapshot time");
      const cells = [];
      for (const tile of tiles.values()) for (const { votes, ...cell } of tile.values()) {
        const status = time - cell.lastSeen > maxAgeMs && !cell.blocked
          ? { state: "unknown", cost: Infinity, reason: "Stale observation" } : traversal(cell, limits);
        cells.push(freeze({ ...cell, count: votes.views.size, surfaces: freeze({ ...cell.surfaces }), ...status }));
      }
      const limitsKey = JSON.stringify([limits?.clearance, limits?.maxSlope, limits?.surfaces?.grass, limits?.surfaces?.gravel]);
      return freeze({ session, epoch, revision, time, resolution, scale, limitsKey, cells: freeze(cells),
        actors: actorsAt(frames, time, actorAgeMs) });
    },
  };
}
