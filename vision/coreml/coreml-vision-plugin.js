import { execFile, spawn } from "node:child_process";
import { access, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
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
const maxFrameBytes = 2 * 1024 * 1024;

async function cachedModel(name, url, files) {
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
    for (const source of files) {
      const file = join(staging, source);
      await mkdir(dirname(file), { recursive: true });
      await run("/usr/bin/curl", ["--fail", "--silent", "--show-error", "--location", "--retry", "2",
        "--max-time", "60", `${url}/${source}`, "--output", file]);
    }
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

    async function launch() {
      const build = await mkdtemp(join(tmpdir(), "scout-coreml-"));
      try {
        const binary = join(build, "vision");
        const models = await getModel();
        await run("/usr/bin/xcrun", ["swiftc", "-O", swiftSource, samSource, "-o", binary], { timeout: 30000 });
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
      if (task === "mask") {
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
          [task === "mask" ? "X-Mask-Width" : "X-Depth-Width"]: width,
          [task === "mask" ? "X-Mask-Height" : "X-Depth-Height"]: height,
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
    mount(server, "yolo", async () => {
      await access(yoloModel);
      return [yoloModel];
    });
  }

  return { name: "scout-coreml-vision", configureServer: install, configurePreviewServer: install };
}
