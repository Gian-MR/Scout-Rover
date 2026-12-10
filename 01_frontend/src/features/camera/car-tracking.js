import { containsPoint, createRoverAssociation } from "../../../../vision/rover-tracking/rover-association.js";
import { createRoverOverlaySmoother } from "../../../../vision/rover-tracking/rover-overlay.js";
import { createWheelEstimator } from "../../../../vision/rover-tracking/rover-wheels.js";

const sampleInterval = 250;
const coreMLSampleInterval = 0;
const maxFrameAge = 1000;
const maxSampleWidth = 640;

export function createCarTracking(onChange, {
  loadDetector, mask,
}) {
  const association = createRoverAssociation();
  const frame = document.createElement("canvas");
  const context = frame.getContext("2d");
  const estimateWheels = createWheelEstimator();
  const smoother = createRoverOverlaySmoother();
  let overlay = null;
  let wheelOverlay = null;
  let skeletonEnabled = true;
  let stillFrame = null;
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
    stillFrame = wheelOverlay = overlay = null;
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

  function bestCandidate(candidates) {
    return candidates.reduce((best, candidate) =>
      !best || (candidate.confidence ?? 0) > (best.confidence ?? 0) ? candidate : best, null);
  }

  function sampleMask(media, box, now) {
    if (!mask.canSample(now)) return;
    const wheels = wheelOverlay?.box === box ? wheelOverlay.points : estimateWheels(frame, box);
    void mask.sample(media, box, now, wheels);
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
    setSkeleton(enabled) {
      skeletonEnabled = enabled;
      const observation = association.observation;
      const box = observation.box ?? bestCandidate(observation.candidates);
      wheelOverlay = enabled && stillFrame && box ? { box, points: estimateWheels(frame, box) } : null;
      smoother.reset();
      updateOverlay(observation);
    },
    sampleStillMask() {
      const { box } = association.observation;
      if (stillFrame && box) sampleMask(stillFrame, box, performance.now());
    },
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
        if (skeletonEnabled && wheelOverlay?.box !== selected) {
          // An in-flight video sample may already have replaced the displayed detection's pixels.
          wheelOverlay = still || !inFlight ? { box: selected, points: estimateWheels(frame, selected) } : null;
        }
        smoother?.reset();
        updateOverlay(association.observation);
        if (stillFrame) sampleMask(stillFrame, selected, now);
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

        const scale = Math.min(1, maxSampleWidth / media.width);
        const width = Math.max(1, Math.round(media.width * scale));
        const height = Math.max(1, Math.round(media.height * scale));
        if (frame.width !== width || frame.height !== height) {
          frame.width = width;
          frame.height = height;
        }
        let maskFrame = null;
        if (!still && association.observation.box && mask.canSample(sampledAt)) {
          const snapshot = document.createElement("canvas");
          const maskScale = Math.min(1, 1280 / Math.max(media.width, media.height));
          snapshot.width = Math.max(1, Math.round(media.width * maskScale));
          snapshot.height = Math.max(1, Math.round(media.height * maskScale));
          snapshot.getContext("2d").drawImage(media.drawable, 0, 0, snapshot.width, snapshot.height);
          maskFrame = { ...media, drawable: snapshot, width: snapshot.width, height: snapshot.height };
        }
        context.drawImage(maskFrame?.drawable ?? media.drawable, 0, 0, width, height);
        lastSampleAt = sampledAt;
        lastSampleKey = media.key;
        const boxes = await detector.detect(frame, inFlight.signal);
        if (generation !== sampledGeneration) return;
        if (!still) association.expire(performance.now());
        const observation = association.update(boxes, sampledAt);
        stillFrame = still ? media : null;
        const box = observation.box ?? bestCandidate(observation.candidates);
        wheelOverlay = skeletonEnabled && box && boxes.includes(box) ? { box, points: estimateWheels(frame, box) } : null;
        updateOverlay(observation);
        if (maskFrame && observation.box && boxes.includes(observation.box)) {
          sampleMask(maskFrame, observation.box, sampledAt);
        }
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
