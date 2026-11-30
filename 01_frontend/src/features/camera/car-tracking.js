const sampleInterval = 250;
const staleAfter = 1000;

export function createCarTracking(onChange) {
  let detector = null;
  let generation = 0;
  let inFlight = false;
  let state = "waiting";
  let lastFrameAt = null;
  let lastSampleAt = -Infinity;
  let boxes = [];

  function show(nextState, nextBoxes = []) {
    if (state === nextState && boxes.length === 0 && nextBoxes.length === 0) return;
    state = nextState;
    boxes = nextBoxes;
    onChange(state, boxes);
  }

  function reset() {
    generation++;
    lastFrameAt = null;
    lastSampleAt = -Infinity;
    show("waiting");
  }

  return {
    reset,
    get boxes() {
      return boxes;
    },
    expire(now) {
      if (lastFrameAt != null && now - lastFrameAt > staleAfter && state !== "unavailable") {
        reset();
      }
    },
    async sample(video, now) {
      lastFrameAt = now;
      if (inFlight || state === "unavailable" || now - lastSampleAt < sampleInterval) return;
      const sampledGeneration = generation;
      inFlight = true;
      lastSampleAt = now;
      try {
        if (!detector) {
          show("loading");
          const { createRcCarDetector } = await import("../../../../vision/inference/rc-car-detector.js");
          detector = await createRcCarDetector();
        }
        if (generation !== sampledGeneration || video.readyState < 2) return;
        const detections = await detector.detect(video);
        if (generation !== sampledGeneration) return;
        show(detections.length ? "found" : "searching", detections);
      } catch {
        detector = null;
        if (generation === sampledGeneration) show("unavailable");
      } finally {
        inFlight = false;
      }
    },
  };
}
