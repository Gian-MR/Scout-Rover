import { localModel } from "../../local-model.js";
import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm";
import detectionModelUrl from "../models/rc-car-yolo26n-mae148-v5.onnx?url";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import wasmModuleUrl from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";

const modelSize = 640;
const planeSize = modelSize * modelSize;
const inputShape = [1, 3, modelSize, modelSize];
const inputPixels = new Float32Array(3 * planeSize);
let session;

async function loadModel() {
  env.wasm.numThreads = 1;
  env.wasm.wasmPaths = { wasm: wasmUrl, mjs: wasmModuleUrl };
  const model = await localModel(detectionModelUrl, "rc-car-yolo26n-mae148-v5.onnx");
  return InferenceSession.create(model, { executionProviders: ["wasm"] });
}

async function detect(pixels) {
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
    return Float32Array.from(output.data);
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
      const output = await detect(data.pixels);
      self.postMessage({ output }, [output.buffer]);
    }
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
