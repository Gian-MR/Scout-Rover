import { boxesInVideo } from "./rc-car-boxes.js";
import { followsBox } from "../../rover-tracking/rover-association.js";

// The exported model expects a square image with aspect-ratio-preserving padding.
const modelSize = 640;

async function loadBrowserModel() {
  const worker = new Worker(new URL("./rc-car-inference.worker.js", import.meta.url), {
    type: "module",
  });
  let pending = null;
  let workerError = null;

  function fail(error) {
    workerError = error;
    worker.terminate();
    const request = pending;
    pending = null;
    request?.reject(error);
  }

  worker.onmessage = ({ data: { output, error } }) => {
    if (error) {
      fail(new Error(error));
      return;
    }
    const request = pending;
    pending = null;
    request?.resolve(output);
  };
  worker.onerror = (event) => fail(new Error(event.message || "The YOLO worker failed."));
  worker.onmessageerror = () => fail(new Error("The YOLO worker response could not be read."));

  function request(message, transfer = []) {
    if (workerError) return Promise.reject(workerError);
    if (pending) return Promise.reject(new Error("YOLO inference is already in progress."));
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
      try {
        worker.postMessage(message, transfer);
      } catch (error) {
        fail(error);
      }
    });
  }

  await request({ type: "initialize" });

  return (pixels) => request({ type: "detect", pixels }, [pixels.buffer]);
}

// The full frame may lose a car when the camera moves slowly past it.
// A second scale can restore a real measurement without extending a stale
// motion estimate. Keep all other detections available for association.
export async function refineCarDetection(frame, focus, boxes, crop, detect) {
  const nearby = boxes.filter((box) => followsBox(box, focus));
  const [weak] = nearby;
  if (nearby.length > 1 || weak?.confidence >= 0.35) return boxes;

  // A crop can confidently detect the last axle as a car exits. A narrow
  // fragment must not replace the appearance used for re-entry matching.
  function fragment(box) {
    const w = box.width * frame.width, h = box.height * frame.height;
    const side = box.x < 0.01 || box.x + box.width > 0.99;
    const end = box.y < 0.01 || box.y + box.height > 0.99;
    return (side && w < 0.6 * h) || (end && h < 0.6 * w);
  }
  if (fragment(focus) || (weak && fragment(weak))) return boxes;
  const w = focus.width * frame.width, h = focus.height * frame.height;
  const side = Math.ceil(1.6 * Math.max(w, h));
  if (Math.min(w, h) < 36 || side >= Math.max(frame.width, frame.height)) return boxes;
  const width = crop.width = Math.min(side, frame.width);
  const height = crop.height = Math.min(side, frame.height);
  const left = Math.max(0, Math.min(frame.width - width, Math.round(focus.x * frame.width + (w - width) / 2)));
  const top = Math.max(0, Math.min(frame.height - height, Math.round(focus.y * frame.height + (h - height) / 2)));
  crop.getContext("2d").drawImage(frame, left, top, width, height, 0, 0, width, height);
  const local = await detect(crop);
  const matches = local.map((box) => ({
    x: (left + box.x * width) / frame.width,
    y: (top + box.y * height) / frame.height,
    width: box.width * width / frame.width,
    height: box.height * height / frame.height,
    confidence: box.confidence,
  })).filter((box) => followsBox(box, focus));
  if (matches.length !== 1 || matches[0].confidence < 0.5) return boxes;
  const [match] = matches;
  // A close-up of the hood alone can outscore the whole car. A retry is
  // local to one sample, so a large change in scale needs a full-frame fit.
  const areaRatio = match.width * match.height / (focus.width * focus.height);
  if (areaRatio < 0.7 || areaRatio > 1.45) return boxes;
  if (fragment(match) || (weak && !followsBox(match, weak))) return boxes;
  if (boxes.some((box) => box !== weak && followsBox(box, match))) return boxes;
  return [match, ...boxes.filter((box) => box !== weak)];
}

export function createRcCarDetector() {
  const detector = createFrameDetector();
  const crop = document.createElement("canvas");
  return {
    get backend() { return detector.backend; },
    async detect(source, signal, focus, still = false) {
      const boxes = await detector.detect(source, signal);
      // Close-up uploads can fill the detector input. Retry once with more
      // padding, using the same content transform to map boxes back.
      if (still && !boxes.length) return detector.detect(source, signal, 0.5);
      if (!focus || detector.backend !== "Core ML") return boxes;
      return refineCarDetection(source, focus, boxes, crop, (image) => detector.detect(image, signal));
    },
  };
}

function createFrameDetector() {
  const frame = document.createElement("canvas");
  frame.width = frame.height = modelSize;
  const context = frame.getContext("2d", { willReadFrequently: true });
  let preferNative = true;
  let nativeReady = false;
  let browserModel;
  let backend;

  return {
    get backend() { return backend; },
    async detect(source, signal, fill = 1) {
      const sourceWidth = source.videoWidth ?? source.width;
      const sourceHeight = source.videoHeight ?? source.height;
      if (!sourceWidth || !sourceHeight || (source.readyState ?? 2) < 2) return [];

      const scale = fill * modelSize / Math.max(sourceWidth, sourceHeight);
      const width = Math.max(1, Math.round(sourceWidth * scale));
      const height = Math.max(1, Math.round(sourceHeight * scale));
      const left = Math.floor((modelSize - width) / 2);
      const top = Math.floor((modelSize - height) / 2);
      context.fillStyle = "#727272";
      context.fillRect(0, 0, modelSize, modelSize);
      context.drawImage(source, left, top, width, height);

      const content = { left, top, width, height };
      // The loopback runner accepts exactly one opaque, padded RGBA frame.
      // Avoid waiting for a PNG encoder while the next video frame is due.
      const { data: pixels } = context.getImageData(0, 0, modelSize, modelSize);
      if (preferNative) {
        try {
          signal?.throwIfAborted();
          const timeout = AbortSignal.timeout(nativeReady ? 5000 : 90000);
          const response = await fetch("/api/vision/yolo", {
            method: "POST",
            body: new Blob([pixels], { type: "application/x-scout-rgba" }),
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          });
          if (response.status !== 429) {
            if (!response.ok) throw new Error("Core ML YOLO unavailable.");
            const buffer = await response.arrayBuffer();
            if (buffer.byteLength !== 300 * 6 * Float32Array.BYTES_PER_ELEMENT) {
              throw new Error("Core ML returned an invalid YOLO output.");
            }
            nativeReady = true;
            backend = "Core ML";
            return boxesInVideo(new Float32Array(buffer), content);
          }
        } catch {
          signal?.throwIfAborted();
          preferNative = false;
        }
      }

      browserModel ??= loadBrowserModel();
      const predict = await browserModel;
      signal?.throwIfAborted();
      const output = await predict(pixels);
      backend = "browser CPU";
      return boxesInVideo(output, content);
    },
  };
}
