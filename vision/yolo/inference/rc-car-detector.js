import { boxesInVideo } from "./rc-car-boxes.js";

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

export function createRcCarDetector() {
  const frame = document.createElement("canvas");
  frame.width = frame.height = modelSize;
  const context = frame.getContext("2d", { willReadFrequently: true });
  let preferNative = true;
  let nativeReady = false;
  let browserModel;
  let backend;

  return {
    get backend() { return backend; },
    async detect(source, signal) {
      const sourceWidth = source.videoWidth ?? source.width;
      const sourceHeight = source.videoHeight ?? source.height;
      if (!sourceWidth || !sourceHeight || (source.readyState ?? 2) < 2) return [];

      const scale = modelSize / Math.max(sourceWidth, sourceHeight);
      const width = Math.max(1, Math.round(sourceWidth * scale));
      const height = Math.max(1, Math.round(sourceHeight * scale));
      const left = Math.floor((modelSize - width) / 2);
      const top = Math.floor((modelSize - height) / 2);
      context.fillStyle = "#727272";
      context.fillRect(0, 0, modelSize, modelSize);
      context.drawImage(source, left, top, width, height);

      const content = { left, top, width, height };
      if (preferNative) {
        try {
          const image = await new Promise((resolve) => frame.toBlob(resolve, "image/png"));
          signal?.throwIfAborted();
          const timeout = AbortSignal.timeout(nativeReady ? 5000 : 90000);
          const response = await fetch("/api/vision/yolo", {
            method: "POST",
            body: image,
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
      const { data: pixels } = context.getImageData(0, 0, modelSize, modelSize);
      const output = await predict(pixels);
      backend = "browser CPU";
      return boxesInVideo(output, content);
    },
  };
}
