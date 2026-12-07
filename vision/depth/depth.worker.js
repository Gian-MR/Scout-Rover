import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import wasmModuleUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";

const modelUrl = "https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model_quantized.onnx";
const mean = [0.485, 0.456, 0.406];
const deviation = [0.229, 0.224, 0.225];
const canvas = new OffscreenCanvas(1, 1);
const ctx = canvas.getContext("2d", { willReadFrequently: true });
let session;

async function estimate(frame) {
  const scale = 518 / Math.min(frame.width, frame.height);
  const width = Math.round(frame.width * scale / 14) * 14;
  const height = Math.round(frame.height * scale / 14) * 14;
  canvas.width = width;
  canvas.height = height;
  ctx.imageSmoothingQuality = "high";
  try {
    ctx.drawImage(frame, 0, 0, width, height);
  } finally {
    frame.close();
  }
  const { data } = ctx.getImageData(0, 0, width, height);
  const plane = width * height;
  const values = new Float32Array(3 * plane);
  for (let channel = 0; channel < 3; channel++) {
    for (let index = 0; index < plane; index++) {
      values[channel * plane + index] = (data[4 * index + channel] / 255 - mean[channel]) / deviation[channel];
    }
  }
  const input = new Tensor("float32", values, [1, 3, height, width]);
  let output;
  try {
    const results = await session.run({ [session.inputNames[0]]: input });
    output = results[session.outputNames[0]];
    const [, mapHeight, mapWidth] = output.dims;
    const depth = Float32Array.from(output.data);
    self.postMessage({ depth, width: mapWidth, height: mapHeight }, [depth.buffer]);
  } finally {
    input.dispose();
    output?.dispose();
  }
}

self.onmessage = async ({ data }) => {
  try {
    if (data.frame) {
      await estimate(data.frame);
    } else {
      env.wasm.numThreads = 1;
      env.wasm.wasmPaths = { wasm: wasmUrl, mjs: wasmModuleUrl };
      session = await InferenceSession.create(modelUrl, { executionProviders: ["wasm"] });
      self.postMessage({ ready: true });
    }
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
