import { sameFrame, sameTimeline } from "../../../../shared/protocol/frame.js";
import { followsBox } from "../../../../vision/rover-tracking/rover-association.js";
import {
  motionBetween, projectBox, registerSilhouette, resemblesRover,
} from "../../../../vision/rover-tracking/rover-motion.js";
import { refineVideoMask } from "../../../../vision/rover-tracking/rover-silhouette.js";
import { frameFit } from "./video-frame.js";

const interval = 0;
const maxAge = 800;
const maxLiveAge = 250;
const maxMaskEdge = 256;
const models = {
  mobilesam: { name: "MobileSAM", endpoint: "/api/vision/mask" },
  edgesam: { name: "EdgeSAM-3x", endpoint: "/api/vision/mask-edgesam" },
};

// Start a crop alongside detection when thumbnail motion still connects this
// frame directly to a recent detector measurement. Never chain predictions.
export function motionPrompt(reference, frame, time) {
  if (!reference?.id || !sameTimeline(reference, frame) || frame.id.sequence <= reference.id.sequence ||
      time < reference.time || time - reference.time > 125) return null;
  const shift = motionBetween(reference.position, frame.position);
  if (!shift) return null;
  const box = projectBox(reference.box, shift);
  if (box.width * box.height < reference.box.width * reference.box.height * 0.9) return null;
  const wheels = reference.wheels?.map(({ x, y }) => ({ x: x + shift.x, y: y + shift.y }));
  return { box, wheels };
}

export function liveMaskCrop({ crop, box, frame }, current, position, age) {
  if (age > maxLiveAge) return null;
  const motion = motionBetween(frame.position, position);
  const projected = motion ? projectBox(box, motion) : box;
  if (!followsBox(current, projected)) return null;
  // Permit a short, box-based fallback for clipping, but never carry the last
  // outline across an exit just because YOLO has yet to deliver the empty frame.
  const previous = frame.position?.image;
  const currentImage = position?.image;
  if (!motion && (age > 125 || (previous && currentImage &&
      !resemblesRover(previous, box, currentImage, current)))) return null;
  const nearlyWhole = projected.width * projected.height >= box.width * box.height * 0.90;
  const fit = motion && previous && currentImage && nearlyWhole
    ? registerSilhouette(previous, currentImage, box, motion) : motion;
  const dx = fit?.x ?? current.x - box.x + (current.width - box.width) / 2;
  const dy = fit?.y ?? current.y - box.y + (current.height - box.height) / 2;
  return { x: crop.x + dx, y: crop.y + dy, width: crop.width, height: crop.height,
    angle: fit?.angle, scale: fit?.scale };
}

export function prepareRoverCrop(frame, box, wheels) {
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
    .map((value) => value / size);
  const crop = { x: x / frame.width, y: y / frame.height, width: size / frame.width, height: size / frame.height };
  const headers = { "X-Rover-Box": prompt.join(",") };
  if (wheels?.length) {
    const points = wheels.flatMap(({ x, y }) => [(x - crop.x) / crop.width, (y - crop.y) / crop.height]);
    headers["X-Rover-Wheels"] = points.map((value) => Math.min(1, Math.max(0, value))).join(",");
  }
  return { input, prompt, headers, crop };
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

function encodeCrop(input, still) {
  // On busy video feeds the browser can defer toBlob until after the mask
  // expires. Only encode the bounded (at most 512²) live crop immediately.
  if (still || !input.toDataURL) return new Promise((done) => input.toBlob(done, "image/jpeg", 0.92));
  const encoded = input.toDataURL("image/jpeg", 0.92).split(",")[1];
  const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(encoded)
    : Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
  return new Blob([bytes], { type: "image/jpeg" });
}

export function createRoverMask(status, getSource, onChange, clock = performance, observe, profiles) {
  const colors = document.createElement("canvas");
  colors.width = colors.height = maxMaskEdge;
  const colorContext = colors.getContext("2d", { willReadFrequently: true });
  let enabled = false;
  let pending = null;
  let waiting = null;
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

  function clear(recovering = false) {
    profiles?.resetView();
    const hadFrame = pending || result || snapshot;
    pending?.abort.abort();
    pending = waiting = result = snapshot = null;
    lastSampleAt = -Infinity;
    report(unavailable ? "rover mask unavailable · toggle to retry"
      : recovering ? "waiting for the rover to return" : "lock onto a car");
    if (hadFrame) onChange();
  }

  function canSample(now) {
    return enabled && !unavailable && now - lastSampleAt >= interval;
  }

  const mask = {
    canSample,
    get canCapture() { return enabled && !unavailable; },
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
      return snapshot && clock.now() - lastSampleAt <= maxAge ? snapshot : null;
    },
    async sample(frame, box, now, wheels) {
      if (!canSample(now)) return;
      if (pending) {
        waiting = { frame, box, now, wheels };
        return;
      }
      const selected = model;
      const ready = readyModels.has(selected);
      lastSampleAt = now;
      const job = { abort: new AbortController() };
      pending = job;
      if (!sameFrame(result?.frame, frame) && frame.still) result = null;
      if (!frame.still) snapshot = { ...frame, maskSnapshot: true };
      report(ready ? "Core ML" : "starting Core ML");
      try {
        const { input, prompt, headers, crop } = prepareRoverCrop(frame, box, wheels);
        const body = await encodeCrop(input, frame.still);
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
        let values = new Float32Array(bytes);
        let image = null;
        if (width === maxMaskEdge && height === maxMaskEdge) {
          colorContext.drawImage(input, 0, 0, width, height);
          image = colorContext.getImageData(0, 0, width, height);
          if (!frame.still) values = refineVideoMask(values, image, prompt, crop);
        }
        profiles?.silhouette(frame, box, image, values);
        const canvas = outline(values, width, height);
        result = { frame, box, crop, canvas, sampledAt: now };
        observe?.(frame, "mask", {
          model: selected === "mobilesam" ? "mobilesam-1a87f0e" : "edgesam-3x-32266dd",
          width, height, visible: !!canvas, backend: "Core ML", prompt: frame.projected ? "motion" : "detection",
        }, { crop });
        report(canvas ? "Core ML" : "no outline found");
        onChange();
      } catch {
        if (pending !== job) return;
        readyModels.delete(selected);
        unavailable = true;
        clear();
      } finally {
        if (pending === job) {
          const next = waiting;
          pending = waiting = null;
          if (next && (next.frame.still || clock.now() - next.now <= maxLiveAge)) {
            void mask.sample(next.frame, next.box, next.now, next.wheels);
          }
        }
      }
    },
    draw(ctx, frame, width, height, box, exact = false, position = null) {
      if (!result?.canvas || !box || !sameTimeline(result.frame, frame)) return;
      let crop = result.crop;
      if (frame.still || exact) {
        if (!sameFrame(result.frame, frame)) return;
      } else {
        crop = liveMaskCrop(result, box, position, clock.now() - result.sampledAt);
        if (!crop) return;
      }
      const viewport = frameFit(frame, width, height);
      if (!viewport) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(viewport.left, viewport.top, viewport.width, viewport.height);
      ctx.clip();
      const x = viewport.left + crop.x * viewport.width, y = viewport.top + crop.y * viewport.height;
      const w = crop.width * viewport.width, h = crop.height * viewport.height;
      if (crop.scale) {
        ctx.translate(x + w / 2, y + h / 2);
        ctx.rotate(crop.angle);
        ctx.scale(crop.scale, crop.scale);
        ctx.translate(-x - w / 2, -y - h / 2);
      }
      ctx.drawImage(result.canvas, x, y, w, h);
      ctx.restore();
    },
  };
  return mask;
}
