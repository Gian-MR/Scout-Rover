import { execFile, spawn } from "node:child_process";
import { nativeModels } from "../model-assets.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
const run = promisify(execFile);
const swiftSource = fileURLToPath(new URL("./coreml-vision.swift", import.meta.url));
const samSource = fileURLToPath(new URL("./coreml-mobile-sam.swift", import.meta.url));
const edgeSource = fileURLToPath(new URL("./coreml-edge-sam.swift", import.meta.url));
const maxFrameBytes = 2 * 1024 * 1024;

function normalizedCoordinates(header, count) {
  const parts = String(header ?? "").split(",");
  const coordinates = parts.map(Number);
  if (parts.length !== count || parts.some((part) => !part.trim()) ||
      coordinates.some((n) => !Number.isFinite(n) || n < 0 || n > 1)) return null;
  return coordinates;
}

export function coreMLVision() {
  function mount(server, task) {
    let native, busy = false, closed = false;
    const isMask = task === "mask" || task === "mask-edgesam";

    async function launch() {
      const build = await mkdtemp(join(tmpdir(), "scout-coreml-"));
      try {
        const binary = join(build, "vision");
        const models = await nativeModels(task);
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
      const type = request.headers["content-type"];
      const rgba = task === "yolo" && type === "application/x-scout-rgba";
      if (request.method !== "POST" || (!rgba && !["image/jpeg", "image/png"].includes(type))) {
        response.writeHead(415).end();
        return;
      }
      const size = Number(request.headers["content-length"]);
      if (!Number.isInteger(size) || size <= 0 || size > maxFrameBytes || (rgba && size !== 640 * 640 * 4)) {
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
        const image = Buffer.concat(chunks);
        if (image.length !== size) throw new Error("Incomplete vision request");
        native ??= await launch();
        const runtime = native;
        if (rgba) {
          runtime.child.stdin.write("rgba\n");
          runtime.child.stdin.write(image);
        } else {
          runtime.child.stdin.write(prompt + image.toString("base64") + "\n");
        }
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
    for (const task of ["depth", "mask", "mask-edgesam", "yolo"]) mount(server, task);
  }

  return { name: "scout-coreml-vision", configureServer: install, configurePreviewServer: install };
}
