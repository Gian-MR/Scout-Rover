const schema = "scout-session/1";
export const recordingLimit = 64 * 1024 * 1024;
const frameLimit = 60000;
const kinds = ["tracking", "depth", "mask", "tag", "selection", "profile"];

// Only retain plain metadata. The key is the original immutable frame ID,
// shared even by cropped copies. Clearing the index releases all associations.
export function createRecorder({ now = () => performance.now(), maxFrames = frameLimit, onLimit } = {}) {
  let data = null;
  let bytes = 0;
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
    start({ overlays = false, video = false } = {}) {
      if (data) throw new Error("Clear the previous recording first.");
      data = { schema, startedMs: now(), overlays, video, frames: [] };
      bytes = 0;
    },
    stop,
    clear() {
      data = null;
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
    observe({ id }, kind, details, overlay) {
      const entry = index.get(id);
      if (!entry) return;
      const result = { ...details, kind, completedMs: now() };
      if (data.overlays && overlay) result.overlay = overlay;
      if (reserve(result)) entry.observations.push(structuredClone(result));
    },
  };
  return recorder;
}

export function readSession(text) {
  const fail = () => { throw new Error("Invalid Scout session"); };
  if (text.length > recordingLimit) fail();
  const data = JSON.parse(text);
  if (data?.schema !== schema || !Array.isArray(data.frames) || data.frames.length > frameLimit ||
    !Number.isFinite(data.startedMs) || !Number.isFinite(data.endedMs) || data.endedMs < data.startedMs) fail();
  let previous = null;
  for (const { id, observations } of data.frames) {
    if (!id || typeof id.session !== "string" || !["clip", "device", "images"].includes(id.source) ||
      !Number.isSafeInteger(id.epoch) || !Number.isSafeInteger(id.sequence) ||
      !Number.isFinite(id.arrivalMs) || id.arrivalMs < data.startedMs || id.arrivalMs > data.endedMs ||
      !(id.mediaMs === null || Number.isFinite(id.mediaMs)) ||
      !Array.isArray(observations)) fail();
    if (previous && (previous.session !== id.session || previous.arrivalMs > id.arrivalMs ||
      previous.epoch > id.epoch || (previous.epoch === id.epoch &&
        (previous.sequence >= id.sequence || previous.source !== id.source)))) fail();
    for (const observation of observations) {
      if (!kinds.includes(observation.kind) || !Number.isFinite(observation.completedMs) ||
        observation.completedMs < id.arrivalMs || observation.completedMs > data.endedMs) fail();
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
  let expected = 0;
  for (const { id, trackingEnabled, observations } of replayFrames(data)) {
    report.presentedGaps += id.skipped ?? 0;
    if (trackingEnabled) expected++;
    for (const result of observations) {
      const times = ages[result.kind];
      if (times) times.push(result.completedMs - id.arrivalMs);
    }
  }
  for (const [kind, times] of Object.entries(ages)) {
    times.sort((a, b) => a - b);
    const fresh = times.filter((ms) => ms <= 200).length;
    report[kind] = {
      count: times.length, fresh, freshHz: duration ? fresh / duration : 0,
      p95Ms: times[Math.ceil(times.length * 0.95) - 1] ?? null,
    };
  }
  report.tracking.missed = Math.max(0, expected - ages.tracking.length);
  return report;
}
