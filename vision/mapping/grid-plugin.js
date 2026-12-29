import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./grid_worker.py", import.meta.url));
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

function validFrame({ id, seq, timeMs, width, height, boxes, seed }, size) {
  if (typeof id !== "string" || !uuid.test(id) || !Number.isSafeInteger(seq) || seq < 0) return false;
  if (timeMs !== undefined && !Number.isFinite(timeMs)) return false;
  if (![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 720) || width * height !== size) return false;
  if (!Array.isArray(boxes) || !boxes.every((box) => {
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) return false;
    const [x, y, right, bottom] = box;
    return 0 <= x && x < right && right <= width && 0 <= y && y < bottom && bottom <= height;
  })) return false;
  if (seq > 0) return seed === undefined;
  // A calibrated tile may extend past the edge of the frame.
  return !!seed && (seed.top === undefined || (Number.isFinite(seed.top) && seed.top >= 0 && seed.top < 1)) &&
    Number.isFinite(seed.focal) && seed.focal > 0 && seed.focal <= 10000 &&
    Array.isArray(seed.corners) && seed.corners.length === 4 &&
    seed.corners.every((p) => Array.isArray(p) && p.length === 2 &&
      p.every((n) => Number.isFinite(n) && Math.abs(n) <= 10000));
}

function install(server) {
  let worker, busy = false;

  function launch() {
    const child = spawn("uv", ["run", "--offline", "--no-project", "--python", "3.12",
      "--with", "opencv-python-headless", "--with", "onnxruntime", "python", script],
      { stdio: ["pipe", "pipe", "inherit"] });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    child.on("error", (error) => server.config.logger.warn(error.message));
    child.stdin.on("error", () => child.kill());
    child.once("close", () => {
      if (worker?.child === child) worker = null;
    });
    return { child, lines };
  }

  server.httpServer?.once("close", () => worker?.child.kill());
  server.middlewares.use("/api/vision/grid", async (request, response) => {
    function reply(status, body) {
      response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
        .end(JSON.stringify(body));
    }
    const lost = (status, reason) => reply(status, { state: "lost", reason });
    if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress)) {
      return lost(403, "local grid worker only");
    }
    let metadata = {}, image;
    if (request.method === "POST") {
      if (request.headers["content-type"] !== "application/octet-stream") return lost(415, "expected grayscale");
      const size = Number(request.headers["content-length"]);
      if (!Number.isInteger(size) || size < 1 || size > 720 * 720) return lost(413, "invalid frame length");
      try {
        metadata = JSON.parse(request.headers["x-grid"]);
        if (!validFrame(metadata, size)) return lost(400, "invalid grid frame");
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        image = Buffer.concat(chunks);
        if (image.length !== size) return lost(400, "incomplete frame");
      } catch {
        return lost(400, "invalid grid request");
      }
    } else if (request.method !== "GET") return lost(405, "expected GET or POST");
    if (busy) return reply(429, { state: "lost", reason: "grid worker busy" });
    busy = true;
    let timer;
    try {
      worker ??= launch();
      const { child, lines } = worker;
      timer = setTimeout(() => child.kill(), 10000);
      child.stdin.write(JSON.stringify(metadata) + "\n");
      if (image) child.stdin.write(image);
      const result = await lines.next();
      if (result.done) throw new Error("Grid worker stopped");
      const { status = 200, ...body } = JSON.parse(result.value);
      reply(status, body);
    } catch (error) {
      worker?.child.kill();
      worker = null;
      server.config.logger.warn(`Grid unavailable: ${error.message}`);
      reply(503, { state: "lost", reason: "grid worker unavailable" });
    } finally {
      clearTimeout(timer);
      busy = false;
    }
  });
}

export function gridVision() {
  return { name: "scout-grid-vision", configureServer: install, configurePreviewServer: install };
}
