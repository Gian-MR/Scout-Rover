// Identity belongs to the original oriented pixels. A resized inference copy
// keeps this ID and supplies its own transform back to the source.
export function sameTimeline(a, b) {
  if (!a || !b) return false;
  if (!a.id || !b.id) return !a.id && !b.id;
  return a.id.session === b.id.session && a.id.source === b.id.source && a.id.epoch === b.id.epoch;
}

export function sameFrame(a, b) {
  return sameTimeline(a, b) && (a.id ? a.id.sequence === b.id.sequence : a.key === b.key);
}

export function createFrameTimeline(session, source, now = () => performance.now(), onFrame) {
  let epoch = 0, sequence = 0, calibration = 0;
  let previous = null, presented = null;

  function reset(nextSource = source, revision = calibration) {
    epoch++;
    source = nextSource;
    calibration = revision;
    sequence = 0;
    previous = presented = null;
  }

  function identify(frame, metadata) {
    if (!frame) return null;
    if (previous && (previous.width !== frame.width || previous.height !== frame.height)) reset();
    // Between video callbacks currentTime advances even though no new pixels
    // were presented. Fallback decoders only expose currentTime.
    if (previous && presented !== null && !metadata) return previous;
    const key = metadata?.mediaTime ?? frame.key;
    if (previous && key < previous.key && !frame.still) reset();
    const count = metadata?.presentedFrames ?? null;
    if (previous && key === previous.key && count === presented) return previous;
    const skipped = count === null || presented === null ? 0 : Math.max(0, count - presented - 1);
    presented = count;
    const { width, height } = frame;
    const id = Object.freeze({
      session, source, epoch, skipped, sequence: ++sequence,
      mediaMs: frame.still ? null : key * 1000, arrivalMs: now(),
      width, height, crop: Object.freeze({ x: 0, y: 0, width, height }), calibration,
    });
    previous = { ...frame, key, id };
    onFrame?.(previous);
    return previous;
  }

  return { identify, reset };
}
