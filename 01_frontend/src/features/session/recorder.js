const schema = "scout-session/1";
export const recordingLimit = 64 * 1024 * 1024;
const frameLimit = 60000;
const kinds = ["tracking", "depth", "mask", "tag", "selection", "profile"];
const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function encodeDepth(values) {
  const bytes = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
  if (!littleEndian) {
    const view = new DataView(new ArrayBuffer(bytes.length));
    values.forEach((n, i) => view.setFloat32(4 * i, n, true));
    return encodeBytes(new Uint8Array(view.buffer));
  }
  return encodeBytes(bytes);
}

function encodeBytes(bytes) {
  if (bytes.toBase64) return bytes.toBase64();
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

export function decodeDepth({ depthF32LE, width, height }) {
  const size = width * height * 4;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 ||
      width > 4096 || height > 4096 || size > recordingLimit ||
      typeof depthF32LE !== "string" || depthF32LE.length !== 4 * Math.ceil(size / 3)) {
    throw new Error("Invalid depth dimensions");
  }
  const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(depthF32LE)
    : Uint8Array.from(atob(depthF32LE), (c) => c.charCodeAt(0));
  if (bytes.length !== size) throw new Error("Incomplete depth sample");
  if (littleEndian) return new Float32Array(bytes.buffer, bytes.byteOffset, size / 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, size);
  return Float32Array.from({ length: size / 4 }, (_, i) => view.getFloat32(4 * i, true));
}

// Only retain plain metadata. The key is the original immutable frame ID,
// shared even by cropped copies. Clearing the index releases all associations.
export function createRecorder({ now = () => performance.now(), maxFrames = frameLimit, onLimit } = {}) {
  let data = null;
  let bytes = 0;
  let lastDepth = null;
  const index = new Map();

  function stop(reason = "operator") {
    if (data && !data.reason) {
      data.endedMs = now();
      data.reason = reason;
      index.clear();
    }
    return data;
  }

  function limit() {
    const saved = stop("limit");
    onLimit?.(saved);
  }

  function reserve(value) {
    // Entries use ASCII schema keys, numbers and fixed tokens. Leave headroom
    // for the manifest, array separators and UTF-8 labels.
    bytes += new TextEncoder().encode(JSON.stringify(value)).length + 1;
    if (bytes <= recordingLimit - 4096) return true;
    limit();
    return false;
  }

  const recorder = {
    get active() { return !!data && !data.reason; },
    get size() { return data?.frames.length ?? 0; },
    start({ overlays = false, video = false, rawDepth = false } = {}) {
      if (data) throw new Error("Clear the previous recording first.");
      data = { schema, startedMs: now(), overlays, video, rawDepth, frames: [] };
      lastDepth = null;
      bytes = 0;
    },
    stop,
    clear() {
      data = null;
      lastDepth = null;
      index.clear();
    },
    capture({ id }, trackingEnabled) {
      if (!recorder.active || !id || index.has(id) || id.arrivalMs < data.startedMs) return;
      const entry = { id, trackingEnabled, observations: [] };
      if (data.frames.length >= maxFrames) {
        limit();
        return;
      }
      if (!reserve(entry)) return;
      data.frames.push(entry);
      index.set(id, entry);
    },
    observe({ id }, kind, details, overlay, depth) {
      const entry = index.get(id);
      if (!entry) return;
      const result = { ...details, kind, completedMs: now() };
      if (data.overlays && overlay) result.overlay = overlay;
      if (kind === "depth" && data.rawDepth && depth instanceof Float32Array &&
          (id.source === "images" || id.epoch !== lastDepth?.epoch || id.arrivalMs - lastDepth.arrivalMs >= 1000)) {
        result.depthF32LE = encodeDepth(depth);
        lastDepth = id;
      }
      if (reserve(result)) entry.observations.push(structuredClone(result));
    },
  };
  return recorder;
}

function validTrack(overlay) {
  const point = (p) => Number.isFinite(p?.x) && Number.isFinite(p?.y) && Math.abs(p.x) <= 3 && Math.abs(p.y) <= 3;
  const box = (b) => point(b) && Number.isFinite(b.width) && Number.isFinite(b.height) &&
    b.width > 0 && b.height > 0 && b.width <= 2 && b.height <= 2;
  const { candidates, wheels, heading } = overlay;
  return typeof overlay === "object" && !Array.isArray(overlay) && (overlay.box == null || box(overlay.box)) &&
    (candidates == null || (Array.isArray(candidates) && candidates.length <= 300 && candidates.every(box))) &&
    (wheels == null || (Array.isArray(wheels) && wheels.length === 4 && wheels.every(point))) &&
    (heading == null || [null, 0, 1].includes(heading.front));
}

export function readSession(text) {
  const fail = () => { throw new Error("Invalid Scout session"); };
  if (typeof text !== "string" || text.length > recordingLimit) fail();
  const data = JSON.parse(text);
  if (data?.schema !== schema || !Array.isArray(data.frames) || data.frames.length > frameLimit ||
    !Number.isFinite(data.startedMs) || !Number.isFinite(data.endedMs) || data.endedMs < data.startedMs) fail();
  let previous = null;
  const natural = (n) => Number.isSafeInteger(n) && n >= 0;
  for (const { id, observations, trackingEnabled } of data.frames) {
    if (!id || typeof id.session !== "string" || !id.session || !["clip", "device", "images"].includes(id.source) ||
      !natural(id.epoch) || !natural(id.sequence) || !id.sequence || !natural(id.skipped) || !natural(id.calibration) ||
      !natural(id.width) || !id.width || !natural(id.height) || !id.height ||
      id.crop?.x !== 0 || id.crop.y !== 0 || id.crop.width !== id.width || id.crop.height !== id.height ||
      !Number.isFinite(id.arrivalMs) || id.arrivalMs < data.startedMs || id.arrivalMs > data.endedMs ||
      (id.source === "images" ? id.mediaMs !== null : !Number.isFinite(id.mediaMs)) ||
      typeof trackingEnabled !== "boolean" || !Array.isArray(observations)) fail();
    if (previous && (previous.session !== id.session || previous.arrivalMs > id.arrivalMs ||
      previous.epoch > id.epoch || (previous.epoch === id.epoch &&
        (previous.sequence >= id.sequence || previous.source !== id.source || previous.mediaMs > id.mediaMs ||
          previous.width !== id.width || previous.height !== id.height || previous.calibration !== id.calibration)))) fail();
    let completed = id.arrivalMs;
    for (const observation of observations) {
      if (!kinds.includes(observation?.kind) || !Number.isFinite(observation.completedMs) ||
        observation.completedMs < completed || observation.completedMs > data.endedMs ||
        (observation.state != null && typeof observation.state !== "string") ||
        (observation.kind === "tracking" && observation.overlay != null && !validTrack(observation.overlay))) fail();
      if (observation.depthF32LE !== undefined) {
        if (observation.kind !== "depth" || !data.rawDepth) fail();
        try {
          if (!decodeDepth(observation).some(Number.isFinite)) fail();
        } catch { fail(); }
      }
      completed = observation.completedMs;
    }
    previous = id;
  }
  return data;
}

// The stored order is capture order. A late completion stays on its input,
// even when the same media time occurs in different passes through a clip.
export function* replayFrames(data, { epoch, asOfMs = Infinity } = {}) {
  for (const frame of data.frames) {
    if (frame.id.arrivalMs > asOfMs) break;
    if (epoch !== undefined && frame.id.epoch !== epoch) continue;
    yield { ...frame, observations: frame.observations.filter((o) => o.completedMs <= asOfMs) };
  }
}

export function sessionReport(data) {
  const duration = (data.endedMs - data.startedMs) / 1000;
  const report = { duration, frames: data.frames.length, presentedGaps: 0 };
  const ages = { tracking: [], depth: [], mask: [] };
  let missed = 0;
  for (const { id, trackingEnabled, observations } of replayFrames(data)) {
    report.presentedGaps += id.skipped ?? 0;
    const seen = new Set();
    for (const result of observations) {
      const times = ages[result.kind];
      if (!times || seen.has(result.kind)) continue;
      seen.add(result.kind);
      times.push(result.completedMs - id.arrivalMs);
    }
    if (trackingEnabled && !seen.has("tracking")) missed++;
  }
  for (const [kind, times] of Object.entries(ages)) {
    times.sort((a, b) => a - b);
    const fresh = times.filter((ms) => ms <= 200).length;
    report[kind] = {
      count: times.length, fresh, freshHz: duration ? fresh / duration : 0,
      p95Ms: times[Math.ceil(times.length * 0.95) - 1] ?? null,
    };
  }
  report.tracking.missed = missed;
  return report;
}
