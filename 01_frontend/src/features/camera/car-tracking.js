import { createRoverAssociation } from "../../../../vision/rover-tracking/rover-association.js";
import { createRoverOverlaySmoother } from "../../../../vision/rover-tracking/rover-overlay.js";
import { detectAprilTag } from "../../../../vision/apriltag/detect-tag.js";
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
  let wheels = null;
  let detector = null;
  let loadingDetector = null;
  let generation = 0;
  let inFlight = null;
  let state = "waiting";
  let lastFrameAt = null;
  let lastSampleAt = -Infinity;
  let lastSampleTime = null;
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
    lastSampleTime = null;
    association.reset();
    wheels = null;
    overlay = null;
    smoother?.reset();
    show("waiting");
  }

  function expire(now) {
    const observation = association.expire(now);
    if (!observation.box && !observation.candidates.length) wheels = null;
    if (observation !== displayed) {
      overlay = null;
      smoother?.reset();
      show(observation.state, observation);
    }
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
      return overlay ?? { observation: association.observation, wheels };
    },
    async sample(video, now) {
      lastFrameAt = now;
      expire(now);
      const interval = detector?.backend === "Core ML" ? coreMLSampleInterval : sampleInterval;
      if (inFlight || state === "unavailable" || now - lastSampleAt < interval) return;
      const sampledGeneration = generation;
      inFlight = new AbortController();
      try {
        if (!detector) {
          show("loading");
          await prepareDetector();
        }
        const sampledAt = performance.now();
        const { videoWidth, videoHeight, currentTime, readyState } = video;
        if (
          generation !== sampledGeneration || readyState < 2 || !videoWidth || !videoHeight ||
          sampledAt - lastFrameAt > maxFrameAge || lastSampleTime === currentTime
        ) return;

        const scale = Math.min(1, maxSampleWidth / videoWidth, maxSampleHeight / videoHeight);
        const width = Math.max(1, Math.round(videoWidth * scale));
        const height = Math.max(1, Math.round(videoHeight * scale));
        if (frame.width !== width || frame.height !== height) {
          frame.width = width;
          frame.height = height;
        }
        // Both detectors read this snapshot before the next video frame can affect the match.
        context.drawImage(video, 0, 0, width, height);
        lastSampleAt = sampledAt;
        lastSampleTime = currentTime;
        const tag = detectAprilTag(frame);
        const boxes = await detector.detect(frame, inFlight.signal);
        if (generation !== sampledGeneration) return;
        association.expire(performance.now());
        const observation = association.update(boxes, tag, sampledAt);
        const score = (box) => box.confidence ?? box.width * box.height;
        const matched = smoother && boxes.includes(observation.box) ? observation.box : null;
        const strongest = matched ?? boxes.reduce((best, box) => !best || score(box) > score(best) ? box : best, null);
        const current = strongest && (observation.box === strongest || observation.candidates.includes(strongest));
        wheels = current ? estimateWheels(frame, strongest) : null;
        overlay = smoother?.update(observation, wheels) ?? null;
        show(observation.state, observation);
      } catch {
        if (generation === sampledGeneration) {
          detector = null;
          association.reset();
          wheels = null;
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
