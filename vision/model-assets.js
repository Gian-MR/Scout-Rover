import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import hashes from "./model-hashes.json" with { type: "json" };

export const cache = join(homedir(), "Library", "Caches", "Scout-Rover");
export const browserDir = fileURLToPath(new URL("../01_frontend/public/models/", import.meta.url));
export const browserDepth = "depth-v2-small-4472b73.onnx";
export const browserDetector = "rc-car-yolo26n-mae148-v5.onnx";
export const nativeNames = {
  depth: "DepthAnythingV2SmallF16.mlpackage",
  mask: "MobileSAM-1a87f0e568226d4bb3f32c0b9d5cdda48408e4c4",
  "mask-edgesam": "EdgeSAM-3x-32266dda3cf1d5ea1cdccd386de1eb3355d0f0b9",
};

export async function verifyAsset(file, expected) {
  const hash = createHash("sha256").update(await readFile(file)).digest("hex");
  if (hash !== expected) throw new Error(`Invalid checksum for ${file}`);
}

export async function verifyPackage(task, directory) {
  for (const [file, digest] of Object.entries(hashes[task])) {
    await verifyAsset(join(directory, file), digest);
  }
}

// Serving never provisions assets. An incomplete cache disables only that runner.
export async function nativeModels(task, root = cache) {
  const directory = task === "yolo"
    ? fileURLToPath(new URL("./coreml/models/rc-car-yolo26n-mae148-v5.mlpackage", import.meta.url))
    : join(root, nativeNames[task]);
  try {
    await verifyPackage(task, directory);
  } catch (error) {
    throw new Error(`${error.message}. Check local assets with npm run vision:prepare`);
  }
  if (task === "mask") return ["mobile_sam_encoder.mlpackage", "mobile_sam_decoder.mlpackage",
    "mobile_sam_prompt_encoder_weights.json"].map((name) => join(directory, name));
  if (task === "mask-edgesam") return ["edge_sam_3x_encoder.mlpackage", "edge_sam_3x_decoder.mlpackage"]
    .map((name) => join(directory, name));
  return [directory];
}
