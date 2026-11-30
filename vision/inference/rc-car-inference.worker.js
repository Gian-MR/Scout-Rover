import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm";
import detectionModelUrl from "../models/yolo26n.onnx?url";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import wasmModuleUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";

const modelSize = 640;
const planeSize = modelSize * modelSize;
const inputShape = [1, 3, modelSize, modelSize];
// YOLO26n is trained on COCO. An RC truck can land in either vehicle class.
const vehicleClasses = new Set([2, 7]);
// The supplied rover photo scores below common COCO thresholds in this stock model.
const minimumConfidence = 0.1;
const inputPixels = new Float32Array(3 * planeSize);
const clamp = (number) => Math.min(1, Math.max(0, number));
let session;

async function loadModel() {
  env.wasm.numThreads = 1;
  env.wasm.wasmPaths = { wasm: wasmUrl, mjs: wasmModuleUrl };
  return InferenceSession.create(detectionModelUrl, { executionProviders: ["wasm"] });
}

function overlap(a, b) {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const shared = width * height;
  return shared / (a.width * a.height + b.width * b.height - shared);
}

function boxesInVideo(output, { left, top, width, height }) {
  const boxes = [];
  // The end-to-end export emits 300 rows of [x1, y1, x2, y2, score, class].
  for (let row = 0; row < output.length; row += 6) {
    const x1 = output[row];
    const y1 = output[row + 1];
    const x2 = output[row + 2];
    const y2 = output[row + 3];
    const confidence = output[row + 4];
    const classId = output[row + 5];
    if (!(confidence >= minimumConfidence) || !vehicleClasses.has(classId)) continue;

    const x = clamp((x1 - left) / width);
    const y = clamp((y1 - top) / height);
    const boxWidth = clamp((x2 - left) / width) - x;
    const boxHeight = clamp((y2 - top) / height) - y;
    if (boxWidth > 0 && boxHeight > 0) {
      boxes.push({ x, y, width: boxWidth, height: boxHeight, confidence });
    }
  }
  // A single vehicle can receive both car and truck labels.
  const distinct = [];
  for (const box of boxes.sort((a, b) => b.confidence - a.confidence)) {
    if (!distinct.some((other) => overlap(box, other) > 0.75)) distinct.push(box);
  }
  return distinct;
}

async function detect(pixels, content) {
  for (let i = 0; i < planeSize; i++) {
    const offset = i * 4;
    inputPixels[i] = pixels[offset] / 255;
    inputPixels[planeSize + i] = pixels[offset + 1] / 255;
    inputPixels[2 * planeSize + i] = pixels[offset + 2] / 255;
  }

  const input = new Tensor("float32", inputPixels, inputShape);
  let output;
  try {
    const result = await session.run({ [session.inputNames[0]]: input });
    output = result[session.outputNames[0]];
    return boxesInVideo(output.data, content);
  } finally {
    input.dispose();
    output?.dispose();
  }
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === "initialize") {
      session = await loadModel();
      self.postMessage({});
    } else {
      self.postMessage({ boxes: await detect(data.pixels, data.content) });
    }
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
