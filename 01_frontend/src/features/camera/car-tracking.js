import { containsPoint, createRoverAssociation } from "../../../../vision/rover-tracking/rover-association.js";
import { createRoverOverlaySmoother } from "../../../../vision/rover-tracking/rover-overlay.js";
import { createWheelEstimator } from "../../../../vision/rover-tracking/rover-wheels.js";

const sampleInterval = 250;
const coreMLSampleInterval = 0;
const maxFrameAge = 1000;
const maxSampleWidth = 640;

export function createCarTracking(onChange, {
  loadDetector, maxObservationAge, maxSampleHeight = Infinity, smoothOverlay = false,
}) {
  const association = createRoverAssociation(maxObservationAge);
  const frame = document.createElement("canvas");
  const context = frame.getContext("2d");
  const estimateWheels = createWheelEstimator();
  const smoother = smoothOverlay ? createRoverOverlaySmoother() : null;
  let overlay = null;
  let wheelOverlay = null;
  let detector = null;
  let loadingDetector = null;
  let generation = 0;
  let inFlight = null;
  let state = "waiting";
  let lastFrameAt = null;
  let lastSampleAt = -Infinity;
  let lastSampleKey = null;
  let displayed = association.observation;

  function show(nextState, observation = association.observation) {
    if (state === nextState && displayed === observation) return;
    state = nextState;
    displayed = observation;
    onChange(state, observation);
  }

  function reset() {
    generation++;
    inFlight?.abort();
    lastFrameAt = null;
    lastSampleAt = -Infinity;
    lastSampleKey = null;
    association.reset();
    wheelOverlay = null;
    overlay = null;
    smoother?.reset();
    show("waiting");
  }

  function expire(now) {
    const observation = association.expire(now);
    if (!observation.box && !observation.candidates.length) wheelOverlay = null;
    if (observation !== displayed) {
      overlay = null;
      smoother?.reset();
      show(observation.state, observation);
    }
  }

  function updateOverlay(observation) {
    overlay = smoother?.update(observation, wheelOverlay?.points ?? null) ?? null;
    show(observation.state, observation);
  }

  function prepareDetector() {
    loadingDetector ??= loadDetector().then((loaded) => {
      detector = loaded;
    }).finally(() => {
      loadingDetector = null;
    });
    return loadingDetector;
  }

  return {
    reset,
    expire,
    preload() {
      // The first sample can retry and report a failure if preloading fails.
      if (!detector) void prepareDetector().catch(() => {});
    },
    get backend() { return detector?.backend; },
    get overlay() {
      return overlay ?? { observation: association.observation, wheels: wheelOverlay?.points ?? null };
    },
    select(point, now, still) {
      if (!still) expire(now);
      const observation = overlay?.observation ?? association.observation;
      if (observation.box && containsPoint(observation.box, point)) {
        association.deselect();
        smoother?.reset();
        updateOverlay(association.observation);
        return true;
      }
      const hits = observation.candidates
        .map((box, index) => containsPoint(box, point) ? index : -1)
        .filter((index) => index >= 0);
      if (hits.length === 0) return false;
      if (hits.length === 1 && association.select(hits[0])) {
        const selected = association.observation.box;
        if (wheelOverlay?.box !== selected) {
          // An in-flight video sample may already have replaced the displayed detection's pixels.
          wheelOverlay = still || !inFlight ? { box: selected, points: estimateWheels(frame, selected) } : null;
        }
        smoother?.reset();
        updateOverlay(association.observation);
      }
      return true;
    },
    async sample(getFrame, now, still = false) {
      lastFrameAt = now;
      if (still && getFrame()?.key === lastSampleKey) return;
      if (!still) expire(now);
      const interval = detector?.backend === "Core ML" ? coreMLSampleInterval : sampleInterval;
      if (inFlight || state === "unavailable" || (!still && now - lastSampleAt < interval)) return;
      const sampledGeneration = generation;
      inFlight = new AbortController();
      try {
        if (!detector) {
          show("loading");
          await prepareDetector();
        }
        const sampledAt = performance.now();
        const media = getFrame();
        if (
          generation !== sampledGeneration || !media || media.still !== still ||
          (!still && sampledAt - lastFrameAt > maxFrameAge) || lastSampleKey === media.key
        ) return;

        const scale = Math.min(1, maxSampleWidth / media.width, maxSampleHeight / media.height);
        const width = Math.max(1, Math.round(media.width * scale));
        const height = Math.max(1, Math.round(media.height * scale));
        if (frame.width !== width || frame.height !== height) {
          frame.width = width;
          frame.height = height;
        }
        context.drawImage(media.drawable, 0, 0, width, height);
        lastSampleAt = sampledAt;
        lastSampleKey = media.key;
        const boxes = await detector.detect(frame, inFlight.signal);
        if (generation !== sampledGeneration) return;
        if (!still) association.expire(performance.now());
        const observation = association.update(boxes, sampledAt);
        const score = (box) => box.confidence ?? box.width * box.height;
        const box = observation.box ?? observation.candidates.reduce(
          (best, candidate) => !best || score(candidate) > score(best) ? candidate : best, null,
        );
        wheelOverlay = box && boxes.includes(box) ? { box, points: estimateWheels(frame, box) } : null;
        updateOverlay(observation);
      } catch {
        if (generation === sampledGeneration) {
          detector = null;
          association.reset();
          wheelOverlay = null;
          overlay = null;
          smoother?.reset();
          show("unavailable");
        }
      } finally {
        inFlight = null;
      }
    },
  };
}
