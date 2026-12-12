import { followsBox } from "../../../../vision/rover-tracking/rover-association.js";
import { frameFit } from "./video-frame.js";

const interval = 0;
const maxAge = 800;
const maxMaskEdge = 256;
const models = {
  mobilesam: { name: "MobileSAM", endpoint: "/api/vision/mask" },
  edgesam: { name: "EdgeSAM-3x", endpoint: "/api/vision/mask-edgesam" },
};

function cropFrame(frame, box) {
  const width = box.width * frame.width;
  const height = box.height * frame.height;
  const size = Math.max(width, height) * 1.35;
  const x = box.x * frame.width + (width - size) / 2;
  const y = box.y * frame.height + (height - size) / 2;
  const input = document.createElement("canvas");
  input.width = input.height = Math.min(512, Math.max(1, Math.ceil(size)));
  const pixels = input.getContext("2d", { alpha: false });
  const scale = input.width / size;
  pixels.setTransform(scale, 0, 0, scale, -x * scale, -y * scale);
  pixels.drawImage(frame.drawable, 0, 0);
  const prompt = [(size - width) / 2, (size - height) / 2, (size + width) / 2, (size + height) / 2]
    .map((value) => value / size).join(",");
  return { input, prompt, x: x / frame.width, y: y / frame.height, width: size / frame.width, height: size / frame.height };
}

function outline(values, width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  const image = context.createImageData(width, height);
  let visible = false;
  for (let i = 0; i < values.length; i++) {
    if (values[i] !== 1) continue;
    const column = i % width;
    if (column > 1 && column < width - 2 && values[i - 1] && values[i + 1] &&
        values[i - 2] && values[i + 2] && values[i - width] && values[i + width] &&
        values[i - 2 * width] && values[i + 2 * width]) continue;
    image.data.set([255, 205, 107, 255], i * 4);
    visible = true;
  }
  if (!visible) return null;
  context.putImageData(image, 0, 0);
  return canvas;
}

export function createRoverMask(status, getSource, onChange) {
  let enabled = false;
  let pending = null;
  let result = null;
  let snapshot = null;
  let lastSampleAt = -Infinity;
  let unavailable = false;
  let model = "mobilesam";
  const readyModels = new Set();

  function report(message) {
    status.hidden = !enabled || getSource() === "demo";
    const description = `${models[model].name} · ${message}`;
    if (status.textContent !== description) status.textContent = description;
  }

  function clear() {
    const hadFrame = pending || result || snapshot;
    pending?.abort.abort();
    pending = result = snapshot = null;
    lastSampleAt = -Infinity;
    report(unavailable ? "rover mask unavailable · toggle to retry" : "lock onto a car");
    if (hadFrame) onChange();
  }

  function canSample(now) {
    return enabled && !unavailable && !pending && now - lastSampleAt >= interval;
  }

  return {
    canSample,
    clear,
    setModel(value) {
      if (model === value) return;
      model = value;
      unavailable = false;
      clear();
    },
    setEnabled(value) {
      enabled = value;
      unavailable = false;
      clear();
    },
    get depthFrame() {
      return snapshot && performance.now() - lastSampleAt <= maxAge ? snapshot : null;
    },
    async sample(frame, box, now, wheels) {
      if (!canSample(now)) return;
      const selected = model;
      const ready = readyModels.has(selected);
      lastSampleAt = now;
      const job = { abort: new AbortController() };
      pending = job;
      if (result?.frame.key !== frame.key && frame.still) result = null;
      if (!frame.still) snapshot = { ...frame, maskSnapshot: true };
      report(ready ? "Core ML" : "starting Core ML");
      try {
        const crop = cropFrame(frame, box);
        const headers = { "X-Rover-Box": crop.prompt };
        if (wheels?.length) {
          const points = wheels.flatMap(({ x, y }) => [(x - crop.x) / crop.width, (y - crop.y) / crop.height]);
          headers["X-Rover-Wheels"] = points.map((value) => Math.min(1, Math.max(0, value))).join(",");
        }
        const body = await new Promise((resolve) => crop.input.toBlob(resolve, "image/jpeg", 0.92));
        if (pending !== job) return;
        if (!body) throw new Error("Rover crop could not be encoded");
        const signal = AbortSignal.any([job.abort.signal, AbortSignal.timeout(ready ? 12000 : 240000)]);
        let response;
        for (let attempt = 0; attempt < 10; attempt++) {
          response = await fetch(models[selected].endpoint, { method: "POST", headers, body, signal });
          if (pending !== job) return;
          if (response.status !== 429 || !frame.still) break;
          await new Promise((resolve) => setTimeout(resolve, 250));
          if (signal.aborted) return;
        }
        if (response.status === 429) {
          lastSampleAt = -Infinity;
          snapshot = null;
          report(frame.still ? "Core ML busy · re-lock to retry" : "Core ML busy");
          return;
        }
        if (!response.ok) throw new Error("Core ML mask request failed");
        const width = Number(response.headers.get("X-Mask-Width"));
        const height = Number(response.headers.get("X-Mask-Height"));
        const bytes = await response.arrayBuffer();
        if (pending !== job) return;
        if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
            width > maxMaskEdge || height > maxMaskEdge || bytes.byteLength !== width * height * 4) {
          throw new Error("Core ML mask dimensions are invalid");
        }
        readyModels.add(selected);
        const canvas = outline(new Float32Array(bytes), width, height);
        result = { frame, box, crop, canvas, sampledAt: now };
        report(canvas ? "Core ML" : "no outline found");
        onChange();
      } catch {
        if (pending !== job) return;
        readyModels.delete(selected);
        unavailable = true;
        clear();
      } finally {
        if (pending === job) pending = null;
      }
    },
    draw(ctx, frame, width, height, box, exact = false) {
      if (!result?.canvas || !box || !frame) return;
      if (frame.still || exact) {
        if (result.frame.key !== frame.key) return;
      } else if (performance.now() - result.sampledAt > maxAge || !followsBox(box, result.box)) {
        return;
      }
      const viewport = frameFit(frame, width, height);
      if (!viewport) return;
      const crop = result.crop;
      ctx.save();
      ctx.beginPath();
      ctx.rect(viewport.left, viewport.top, viewport.width, viewport.height);
      ctx.clip();
      ctx.drawImage(result.canvas, viewport.left + crop.x * viewport.width,
        viewport.top + crop.y * viewport.height, crop.width * viewport.width, crop.height * viewport.height);
      ctx.restore();
    },
  };
}
