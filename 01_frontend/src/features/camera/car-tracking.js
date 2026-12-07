import { createRoverAssociation } from "../../../../vision/rover-association.js";
import { detectAprilTag } from "../../../../vision/apriltag/detect-tag.js";
import { createWheelEstimator } from "../../../../vision/rover-wheels.js";

const sampleInterval = 250;
const maxFrameAge = 1000;
const maxSampleWidth = 640;

export function createCarTracking(onChange, { loadDetector, maxObservationAge, maxSampleHeight = Infinity }) {
  const association = createRoverAssociation(maxObservationAge);
  const frame = document.createElement("canvas");
  const context = frame.getContext("2d");
  const estimateWheels = createWheelEstimator();
  let wheels = null;
  let detector = null;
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
    show("waiting");
  }

  function expire(now) {
    const observation = association.expire(now);
    if (!observation.box && !observation.candidates.length) wheels = null;
    if (observation !== displayed) show(observation.state, observation);
  }

  return {
    reset,
    expire,
    get observation() {
      return association.observation;
    },
    get wheels() {
      return wheels;
    },
    async sample(video, now) {
      lastFrameAt = now;
      expire(now);
      if (inFlight || state === "unavailable" || now - lastSampleAt < sampleInterval) return;
      const sampledGeneration = generation;
      inFlight = new AbortController();
      try {
        if (!detector) {
          show("loading");
          detector = await loadDetector();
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
        const strongest = boxes.reduce((best, box) => !best || score(box) > score(best) ? box : best, null);
        const current = strongest && (observation.box === strongest || observation.candidates.includes(strongest));
        wheels = current ? estimateWheels(frame, strongest) : null;
        show(observation.state, observation);
      } catch {
        if (generation === sampledGeneration) {
          detector = null;
          association.reset();
          wheels = null;
          show("unavailable");
        }
      } finally {
        inFlight = null;
      }
    },
  };
}
