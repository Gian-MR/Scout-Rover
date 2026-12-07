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
const yoloModel = fileURLToPath(new URL("./yolo/models/rc-car-yolo26n-mae148-v5.mlpackage", import.meta.url));
const maxFrameBytes = 2 * 1024 * 1024;

async function modelPackage() {
  const cache = join(homedir(), "Library", "Caches", "Scout-Rover");
  const destination = join(cache, packageName);
  const verify = () => Promise.all(sources.map((name) => access(join(destination, name))));
  try {
    await verify();
    return destination;
  } catch {
    await mkdir(cache, { recursive: true });
  }
  const download = await mkdtemp(join(cache, "download-"));
  const staging = join(download, packageName);
  try {
    for (const name of sources) {
      const file = join(staging, name);
      await mkdir(dirname(file), { recursive: true });
      await run("/usr/bin/curl", ["--fail", "--silent", "--show-error", "--location", "--retry", "2",
        "--max-time", "60", `${modelUrl}/${packageName}/${name}`, "--output", file]);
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

export function coreMLVision() {
  function mount(server, task, getModel) {
    let native, busy = false, closed = false;

    async function launch() {
      const build = await mkdtemp(join(tmpdir(), "scout-coreml-"));
      try {
        const binary = join(build, "vision");
        const model = await getModel();
        await run("/usr/bin/xcrun", ["swiftc", "-O", swiftSource, "-o", binary], { timeout: 30000 });
        await run("/usr/bin/xcrun", ["coremlcompiler", "compile", model, build], { timeout: 30000 });
        if (closed) throw new Error("Vite stopped before Core ML was ready");
        const child = spawn(binary, [join(build, basename(model, ".mlpackage") + ".mlmodelc"), task], { stdio: ["pipe", "pipe", "inherit"] });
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
        runtime.child.stdin.write(Buffer.concat(chunks).toString("base64") + "\n");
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
          "X-Depth-Width": width,
          "X-Depth-Height": height,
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
    mount(server, "depth", modelPackage);
    mount(server, "yolo", async () => {
      await access(yoloModel);
      return yoloModel;
    });
  }

  return { name: "scout-coreml-vision", configureServer: install, configurePreviewServer: install };
}
