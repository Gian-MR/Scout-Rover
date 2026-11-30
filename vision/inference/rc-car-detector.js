// The exported model expects a square image with aspect-ratio-preserving padding.
const modelSize = 640;

export async function createRcCarDetector() {
  const worker = new Worker(new URL("./rc-car-inference.worker.js", import.meta.url), {
    type: "module",
  });
  const frame = document.createElement("canvas");
  frame.width = frame.height = modelSize;
  const context = frame.getContext("2d", { willReadFrequently: true });
  let pending = null;
  let workerError = null;

  function fail(error) {
    workerError = error;
    worker.terminate();
    const request = pending;
    pending = null;
    request?.reject(error);
  }

  worker.onmessage = ({ data: { boxes, error } }) => {
    if (error) {
      fail(new Error(error));
      return;
    }
    const request = pending;
    pending = null;
    request?.resolve(boxes);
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

  return {
    async detect(source) {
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

      const { data: pixels } = context.getImageData(0, 0, modelSize, modelSize);
      return request({ type: "detect", pixels, content: { left, top, width, height } }, [
        pixels.buffer,
      ]);
    },
  };
}
