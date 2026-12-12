import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const packageName = "DepthAnythingV2SmallF16.mlpackage";
const modelUrl = "https://huggingface.co/apple/coreml-depth-anything-v2-small/resolve/cfef6f6f2a70783dedc0bfae40cecbc2052285d3";
const sources = ["Manifest.json", "Data/com.apple.CoreML/model.mlmodel", "Data/com.apple.CoreML/weights/weight.bin"];
const swiftSource = fileURLToPath(new URL("./coreml-vision.swift", import.meta.url));
const yoloModel = fileURLToPath(new URL("./models/rc-car-yolo26n-mae148-v5.mlpackage", import.meta.url));
const samSource = fileURLToPath(new URL("./coreml-mobile-sam.swift", import.meta.url));
const samRevision = "1a87f0e568226d4bb3f32c0b9d5cdda48408e4c4";
const samPackages = ["mobile_sam_encoder.mlpackage", "mobile_sam_decoder.mlpackage"];
const samPrompt = "mobile_sam_prompt_encoder_weights.json";
const samFiles = [...samPackages.flatMap((name) => sources.map((file) => `${name}/${file}`)), samPrompt];
const edgeSource = fileURLToPath(new URL("./coreml-edge-sam.swift", import.meta.url));
const edgeRevision = "32266dda3cf1d5ea1cdccd386de1eb3355d0f0b9";
const edgeUrl = `https://huggingface.co/spaces/chongzhou/EdgeSAM/resolve/${edgeRevision}/weights`;
const edgeArchives = [
  ["edge_sam_3x_encoder.mlpackage", "9c749659493a12948937a845cc9c0578930c3532ebbdbaf64c71a32c7a3a6dec"],
  ["edge_sam_3x_decoder.mlpackage", "f8a278c28ee831e1a43e6f8e1ea5f2c9f0dd7dc4965ef6126204958217fcff7e"],
];
const edgeFiles = edgeArchives.flatMap(([name]) => sources.map((file) => `${name}/${file}`));
const maxFrameBytes = 2 * 1024 * 1024;

function downloadFile(url, file) {
  return run("/usr/bin/curl", ["--fail", "--silent", "--show-error", "--location", "--retry", "2",
    "--max-time", "60", url, "--output", file]);
}

async function cachedModel(name, url, files, prepare) {
  const cache = join(homedir(), "Library", "Caches", "Scout-Rover");
  const destination = join(cache, name);
  const verify = () => Promise.all(files.map((file) => access(join(destination, file))));
  try {
    await verify();
    return destination;
  } catch {
    await mkdir(cache, { recursive: true });
  }
  const download = await mkdtemp(join(cache, "download-"));
  const staging = join(download, name);
  try {
    if (prepare) {
      await mkdir(staging);
      await prepare(url, staging);
    } else {
      for (const source of files) {
        const file = join(staging, source);
        await mkdir(dirname(file), { recursive: true });
        await downloadFile(`${url}/${source}`, file);
      }
    }
    await Promise.all(files.map((file) => access(join(staging, file))));
    try {
      await rename(staging, destination);
    } catch (error) {
      if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST") throw error;
      await verify();
    }
    return destination;
  } finally {
    await rm(download, { recursive: true, force: true });
  }
}

async function prepareEdgePackages(url, staging) {
  for (const [name, expectedHash] of edgeArchives) {
    const archive = join(dirname(staging), `${name}.zip`);
    await downloadFile(`${url}/${name}.zip`, archive);
    const hash = createHash("sha256").update(await readFile(archive)).digest("hex");
    if (hash !== expectedHash) throw new Error(`Invalid EdgeSAM archive checksum for ${name}`);
    await run("/usr/bin/unzip", ["-q", archive, "-d", staging], { timeout: 30000 });
  }
}

function normalizedCoordinates(header, count) {
  const parts = String(header ?? "").split(",");
  const coordinates = parts.map(Number);
  if (parts.length !== count || parts.some((part) => !part.trim()) ||
      coordinates.some((n) => !Number.isFinite(n) || n < 0 || n > 1)) return null;
  return coordinates;
}

export function coreMLVision() {
  function mount(server, task, getModel) {
    let native, busy = false, closed = false;
    const isMask = task === "mask" || task === "mask-edgesam";

    async function launch() {
      const build = await mkdtemp(join(tmpdir(), "scout-coreml-"));
      try {
        const binary = join(build, "vision");
        const models = await getModel();
        await run("/usr/bin/xcrun", ["swiftc", "-O", swiftSource, samSource, edgeSource, "-o", binary], { timeout: 30000 });
        const compiled = await Promise.all(models.map(async (model) => {
          if (!model.endsWith(".mlpackage")) return model;
          await run("/usr/bin/xcrun", ["coremlcompiler", "compile", model, build], { timeout: 30000 });
          return join(build, basename(model, ".mlpackage") + ".mlmodelc");
        }));
        if (closed) throw new Error("Vite stopped before Core ML was ready");
        const child = spawn(binary, [task, ...compiled], { stdio: ["pipe", "pipe", "inherit"] });
        const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
        const runtime = { child, lines };
        child.on("error", (error) => server.config.logger.warn(error.message));
        child.stdin.on("error", () => child.kill());
        child.once("close", () => {
          if (native === runtime) native = null;
          void rm(build, { recursive: true, force: true });
        });
        return runtime;
      } catch (error) {
        await rm(build, { recursive: true, force: true });
        throw error;
      }
    }

    server.httpServer?.once("close", () => {
      closed = true;
      native?.child.kill();
    });

    server.middlewares.use(`/api/vision/${task}`, async (request, response) => {
      if (request.method !== "POST" || !["image/jpeg", "image/png"].includes(request.headers["content-type"])) {
        response.writeHead(415).end();
        return;
      }
      const size = Number(request.headers["content-length"]);
      if (!Number.isInteger(size) || size <= 0 || size > maxFrameBytes) {
        response.writeHead(413).end();
        return;
      }
      let prompt = "";
      if (isMask) {
        const box = normalizedCoordinates(request.headers["x-rover-box"], 4);
        const wheels = request.headers["x-rover-wheels"] === undefined
          ? [] : normalizedCoordinates(request.headers["x-rover-wheels"], 8);
        if (!box || !wheels || box[0] >= box[2] || box[1] >= box[3]) {
          response.writeHead(400).end();
          return;
        }
        prompt = [...box, ...wheels].join(",") + " ";
      }
      if (busy) {
        response.writeHead(429).end();
        return;
      }
      busy = true;
      try {
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        native ??= await launch();
        const runtime = native;
        runtime.child.stdin.write(prompt + Buffer.concat(chunks).toString("base64") + "\n");
        const result = await runtime.lines.next();
        if (result.done || result.value === "error") throw new Error("Core ML returned no prediction");
        const [width, height, encoded] = result.value.split(" ");
        const pixels = Buffer.from(encoded, "base64");
        if (!pixels.length || pixels.length !== Number(width) * Number(height) * Float32Array.BYTES_PER_ELEMENT) {
          throw new Error("Core ML returned invalid output");
        }
        response.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Cache-Control": "no-store",
          [isMask ? "X-Mask-Width" : "X-Depth-Width"]: width,
          [isMask ? "X-Mask-Height" : "X-Depth-Height"]: height,
        }).end(pixels);
      } catch (error) {
        server.config.logger.warn(`Core ML ${task} unavailable: ${error.message}`);
        if (!response.destroyed) response.writeHead(503).end();
      } finally {
        busy = false;
      }
    });
  }

  function install(server) {
    if (process.platform !== "darwin" || process.arch !== "arm64") return;
    mount(server, "depth", async () => [
      await cachedModel(packageName, `${modelUrl}/${packageName}`, sources),
    ]);
    mount(server, "mask", async () => {
      const directory = await cachedModel(`MobileSAM-${samRevision}`,
        `https://huggingface.co/mlboydaisuke/MobileSAM-CoreML/resolve/${samRevision}`, samFiles);
      return [...samPackages, samPrompt].map((file) => join(directory, file));
    });
    mount(server, "mask-edgesam", async () => {
      const directory = await cachedModel(`EdgeSAM-3x-${edgeRevision}`, edgeUrl, edgeFiles, prepareEdgePackages);
      return edgeArchives.map(([name]) => join(directory, name));
    });
    mount(server, "yolo", async () => {
      await access(yoloModel);
      return [yoloModel];
    });
  }

  return { name: "scout-coreml-vision", configureServer: install, configurePreviewServer: install };
}
