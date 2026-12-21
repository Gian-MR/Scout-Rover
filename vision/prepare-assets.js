import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { cache, browserDir, browserDepth, browserDetector, nativeModels, nativeNames,
  verifyAsset, verifyPackage } from "./model-assets.js";
import hashes from "./model-hashes.json" with { type: "json" };

const run = promisify(execFile);
const hf = "https://huggingface.co";
const urls = {
  depth: `${hf}/apple/coreml-depth-anything-v2-small/resolve/cfef6f6f2a70783dedc0bfae40cecbc2052285d3/${nativeNames.depth}`,
  mask: `${hf}/mlboydaisuke/MobileSAM-CoreML/resolve/${nativeNames.mask.slice("MobileSAM-".length)}`,
  "mask-edgesam": `${hf}/spaces/chongzhou/EdgeSAM/resolve/${nativeNames["mask-edgesam"].slice("EdgeSAM-3x-".length)}/weights`,
  browser: `${hf}/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model_quantized.onnx`,
};
const archives = {
  "edge_sam_3x_encoder.mlpackage.zip": "9c749659493a12948937a845cc9c0578930c3532ebbdbaf64c71a32c7a3a6dec",
  "edge_sam_3x_decoder.mlpackage.zip": "f8a278c28ee831e1a43e6f8e1ea5f2c9f0dd7dc4965ef6126204958217fcff7e",
};

async function download(url, file) {
  await mkdir(dirname(file), { recursive: true });
  await run("curl", ["--fail", "--silent", "--show-error", "--location", "--proto", "=https",
    "--retry", "2", "--max-time", "180", url, "--output", file]);
}

async function prepare(task) {
  const browser = task === "browser";
  const root = browser ? browserDir : cache;
  const name = browser ? browserDepth : nativeNames[task];
  const destination = join(root, name);
  const verify = (path) => browser ? verifyAsset(path, hashes.browser[browserDepth]) : verifyPackage(task, path);
  try {
    await verify(destination);
    return;
  } catch (error) {
    if (error.code !== "ENOENT" || process.argv.includes("--check")) throw error;
  }
  await mkdir(root, { recursive: true });
  const temp = await mkdtemp(join(root, ".scout-"));
  const staged = join(temp, name);
  try {
    if (browser) {
      await download(urls.browser, staged);
    } else if (task === "mask-edgesam") {
      for (const [file, hash] of Object.entries(archives)) {
        const zip = join(temp, file);
        await download(`${urls[task]}/${file}`, zip);
        await verifyAsset(zip, hash);
        await run("unzip", ["-q", zip, "-d", staged], { timeout: 30000 });
      }
    } else {
      for (const file of Object.keys(hashes[task])) {
        await download(`${urls[task]}/${file}`, join(staged, file));
      }
    }
    await verify(staged);
    await rename(staged, destination);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

const tasks = {
  "browser detector": () => verifyAsset(fileURLToPath(new URL("./yolo/models/" + browserDetector, import.meta.url)),
    hashes.browser[browserDetector]),
  "browser depth": () => prepare("browser"),
};
if (process.platform === "darwin" && process.arch === "arm64") {
  tasks.yolo = () => nativeModels("yolo");
  for (const task of Object.keys(nativeNames)) tasks[task] = () => prepare(task);
}
for (const [name, check] of Object.entries(tasks)) {
  try {
    await check();
    console.log("Verified", name);
  } catch (error) {
    console.error(name, error.message);
    process.exitCode = 1;
  }
}
