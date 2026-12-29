import { boxesInVideo } from "./rc-car-boxes.js";
import { coversSameCar, followsBox, grownFrom } from "../../rover-tracking/rover-association.js";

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

// A closer look can confidently detect the last axle as a car exits. A narrow
// fragment must not replace the appearance used for re-entry matching.
function isFragment(frame, box) {
  const w = box.width * frame.width, h = box.height * frame.height;
  const side = box.x < 0.01 || box.x + box.width > 0.99;
  const end = box.y < 0.01 || box.y + box.height > 0.99;
  return (side && w < 0.6 * h) || (end && h < 0.6 * w);
}

// The full frame may lose a car when the camera moves slowly past it.
// A second scale can restore a real measurement without extending a stale
// motion estimate. Keep all other detections available for association.
// Set partial if the focus may cover only part of the car.
export async function refineCarDetection(frame, focus, boxes, crop, detect, partial = false) {
  const nearby = boxes.filter((box) => followsBox(box, focus));
  const [weak] = nearby;
  if (nearby.length > 1 || weak?.confidence >= 0.35) return boxes;

  if (isFragment(frame, focus) || (weak && isFragment(frame, weak))) return boxes;
  const w = focus.width * frame.width, h = focus.height * frame.height;
  if (Math.min(w, h) < 36) return boxes;
  // No single magnification finds every car. Stop at the first one that does.
  for (const scale of [1.6, 2, 1.4]) {
    const side = Math.ceil(scale * Math.max(w, h));
    if (side >= Math.max(frame.width, frame.height)) continue;
    const local = await detectRegion(frame, crop, detect,
      focus.x * frame.width + (w - side) / 2, focus.y * frame.height + (h - side) / 2, side);
    const matches = local.filter((box) => followsBox(box, focus) || (partial && grownFrom(box, focus)));
    if (matches.length !== 1 || matches[0].confidence < 0.35) continue;
    const [match] = matches;
    // A close-up of the hood alone can outscore the whole car. A retry is
    // local to one sample, so a large change in scale needs a full-frame fit.
    const areaRatio = match.width * match.height / (focus.width * focus.height);
    if (areaRatio < 0.7 || (areaRatio > 1.45 && !partial)) continue;
    if (isFragment(frame, match) || (weak && !followsBox(match, weak))) continue;
    if (boxes.some((box) => box !== weak && followsBox(box, match))) continue;
    return [match, ...boxes.filter((box) => box !== weak)];
  }
  return boxes;
}

// Detect inside a square region, shifted to stay within the frame, and map
// the boxes back to fractions of the frame.
async function detectRegion(frame, crop, detect, x, y, side) {
  const width = crop.width = Math.min(side, frame.width);
  const height = crop.height = Math.min(side, frame.height);
  const left = Math.max(0, Math.min(frame.width - width, Math.round(x)));
  const top = Math.max(0, Math.min(frame.height - height, Math.round(y)));
  crop.getContext("2d").drawImage(frame, left, top, width, height, 0, 0, width, height);
  return (await detect(crop)).map((box) => ({
    x: (left + box.x * width) / frame.width,
    y: (top + box.y * height) / frame.height,
    width: box.width * width / frame.width,
    height: box.height * height / frame.height,
    confidence: box.confidence,
  }));
}

// Small cars disappear when a tall or wide frame is scaled to the model input.
// Overlapping squares along the long side find them at a larger scale. A fine
// search adds squares two thirds that size, for the smallest cars. Set whole to
// skip narrow fragments at the frame's edge.
export async function searchCarDetections(frame, boxes, crop, detect, { fine = false, whole = false } = {}) {
  const short = Math.min(frame.width, frame.height);
  const found = [];
  const offsets = (length, side) => {
    const steps = Math.ceil((length - side) / (0.4 * short));
    return Array.from({ length: steps + 1 }, (_, i) => steps ? Math.round((length - side) * i / steps) : 0);
  };
  for (const side of fine ? [short, Math.round(short / 1.5)] : [short]) {
    if (side === frame.width && side === frame.height) continue;
    for (const top of offsets(frame.height, side)) for (const left of offsets(frame.width, side)) {
      for (const box of await detectRegion(frame, crop, detect, left, top, side)) {
        if (box.confidence < 0.35 || (whole && isFragment(frame, box))) continue;
        // A square's inner border cuts cars in half. Prefer another square's whole view.
        const edge = 0.01 * side;
        const x = box.x * frame.width - left, y = box.y * frame.height - top;
        const cut = (left > 0 && x < edge) || (top > 0 && y < edge) ||
          (left + side < frame.width && x + box.width * frame.width > side - edge) ||
          (top + side < frame.height && y + box.height * frame.height > side - edge);
        found.push({ box, cut });
      }
    }
  }
  for (const box of boxes) {
    if (box.confidence < 0.35) continue;
    // Squares only see parts of a car that fills most of the frame. Two separate
    // finds inside a large box are more likely two cars than parts of one.
    const large = Math.max(box.width * frame.width, box.height * frame.height) >= 0.75 * short;
    const inside = found.filter((item) => coversSameCar(item.box, box, 0.8));
    const separate = inside.some((a) => inside.some((b) => !coversSameCar(a.box, b.box, 0.3)));
    if (large && !separate) for (const item of inside) found.splice(found.indexOf(item), 1);
    found.push({ box, cut: false });
  }
  found.sort((a, b) => a.cut - b.cut || b.box.confidence - a.box.confidence);
  const kept = [];
  for (const { box, cut } of found) {
    // A slice of a car can reach past the padding of its whole view.
    if (!kept.some((other) => coversSameCar(other, box, cut ? 0.3 : undefined))) kept.push(box);
  }
  // Weak full-frame boxes stay available unless a better view replaced them.
  return [...kept, ...boxes.filter((box) => box.confidence < 0.35 && !kept.some((other) => coversSameCar(other, box)))];
}

export function createRcCarDetector() {
  const detector = createFrameDetector();
  const crop = document.createElement("canvas");
  return {
    get backend() { return detector.backend; },
    async detect(source, signal, focus, still = false, { search = false, fine = false, partial = false } = {}) {
      const boxes = await detector.detect(source, signal);
      // Close-up uploads can fill the detector input. Retry once with more
      // padding, using the same content transform to map boxes back.
      if (still && !boxes.length) return detector.detect(source, signal, 0.5);
      if (detector.backend !== "Core ML") return boxes;
      const detect = (image) => detector.detect(image, signal);
      const refined = focus ? await refineCarDetection(source, focus, boxes, crop, detect, partial) : boxes;
      if (!search) return refined;
      // A whole car that just went missing may be leaving the frame.
      return searchCarDetections(source, refined, crop, detect, { fine, whole: !!focus && !partial });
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
