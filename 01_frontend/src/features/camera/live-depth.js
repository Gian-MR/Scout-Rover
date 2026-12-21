import { sameFrame, sameTimeline } from "../../../../shared/protocol/frame.js";
import { $ } from "../../shared/dom.js";

// Samples of the Inferno color map, ordered from far to near.
const inferno = [
  [0, 0, 4], [22, 11, 57], [66, 10, 104], [106, 23, 110],
  [147, 38, 103], [188, 55, 84], [221, 81, 58], [243, 116, 28],
  [252, 165, 10], [246, 215, 70], [252, 255, 164],
];
const palette = Array.from({ length: 256 }, (_, index) => {
  // Lift the far end out of near-black and give distant surfaces more colors.
  // The curve preserves depth order and keeps the nearest value at bright yellow.
  const depth = index / 255;
  const tone = 0.15 + 0.85 * depth ** 0.55;
  const position = tone * (inferno.length - 1);
  const low = Math.floor(position), high = Math.ceil(position);
  return inferno[low].map((color, channel) => color + (inferno[high][channel] - color) * (position - low));
});

export function bindLiveDepth(getFrame, captureRoverOverlay, selectRover, observe) {
  const toggle = $("liveDepth");
  const comparison = $("depthComparison");
  const status = $("depthStatus");
  const screen = $("screen");
  const original = $("depthOriginal");
  const map = $("depthMap");
  const sample = document.createElement("canvas");
  const sampleContext = sample.getContext("2d");
  const nativeInput = document.createElement("canvas");
  // Apple's Core ML export has a fixed input size.
  nativeInput.width = 518;
  nativeInput.height = 392;
  const nativeContext = nativeInput.getContext("2d");
  const heatmap = document.createElement("canvas");
  const heatmapContext = heatmap.getContext("2d");
  let active = null;
  let animation = null;
  let renderedFrame = null;
  let renderedMaskFrame = null;

  function setStatus(message) {
    if (status.textContent !== message) status.textContent = message;
  }

  function clearComparison() {
    comparison.hidden = true;
    screen.hidden = false;
    delete comparison.dataset.frame;
    delete comparison.dataset.backend;
    original.width = map.width = 1;
    renderedFrame = renderedMaskFrame = null;
  }

  function stop() {
    active?.abort.abort();
    active?.worker?.terminate();
    active = null;
    if (animation !== null) cancelAnimationFrame(animation);
    animation = null;
    sample.width = sample.height = 1;
    toggle.setAttribute("aria-pressed", "false");
    clearComparison();
  }

  function fail(current, error) {
    if (active !== current) return;
    console.error("Live depth:", error);
    stop();
    status.hidden = false;
    setStatus("Depth unavailable. Select Live depth to retry.");
  }

  function canPresent(current, submitted) {
    const latest = getFrame();
    return active === current && (submitted.still ? sameFrame(latest, submitted) : sameTimeline(latest, submitted));
  }

  function nextFrame(current) {
    if (active !== current || animation !== null || current.loadingWorker || current.pending) return;
    animation = requestAnimationFrame(() => {
      animation = null;
      if (active !== current) return;
      const frame = getFrame();
      if (document.hidden || !frame || sameFrame(frame, current.lastFrame)) {
        if (!current.images) nextFrame(current);
        return;
      }
      void sampleFrame(current, frame);
    });
  }

  async function sampleFrame(current, frame) {
    current.lastFrame = frame;
    current.pending = frame;
    if (sample.width !== frame.width) sample.width = frame.width;
    if (sample.height !== frame.height) sample.height = frame.height;
    try {
      sampleContext.drawImage(frame.drawable, 0, 0);
      current.sampleOverlay = captureRoverOverlay(frame);
      if (current.worker) {
        const bitmap = await createImageBitmap(sample);
        if (active === current) current.worker.postMessage({ frame: bitmap }, [bitmap]);
        else bitmap.close();
      } else {
        await nativeFrame(current, frame);
      }
    } catch (error) {
      fail(current, error);
    }
  }

  function completeFrame(current, frame) {
    current.pending = null;
    if (!frame.still || !sameFrame(frame, getFrame())) nextFrame(current);
  }

  async function nativeFrame(current, frame) {
    nativeContext.drawImage(sample, 0, 0, nativeInput.width, nativeInput.height);
    const jpeg = await new Promise((resolve) => nativeInput.toBlob(resolve, "image/jpeg", 0.85));
    if (active !== current) return;
    try {
      const response = await fetch("/api/vision/depth", {
        method: "POST",
        body: jpeg,
        signal: AbortSignal.any([current.abort.signal, AbortSignal.timeout(current.ready ? 5000 : 120000)]),
      });
      if (active !== current) return;
      if (response.status === 429) {
        current.lastFrame = null;
        completeFrame(current, frame);
        return;
      }
      if (!response.ok) throw new Error("Core ML endpoint unavailable");
      const width = Number(response.headers.get("X-Depth-Width"));
      const height = Number(response.headers.get("X-Depth-Height"));
      const depth = new Float32Array(await response.arrayBuffer());
      if (!width || !height || depth.length !== width * height) throw new Error("Invalid Core ML depth image");
      if (active !== current) return;
      current.ready = true;
      if (canPresent(current, frame)) render({ depth, width, height }, "coreml", current, frame);
      completeFrame(current, frame);
    } catch {
      if (active === current) startBrowser(current);
    }
  }

  function drawOriginal(frame, drawOverlay) {
    const context = original.getContext("2d");
    if (frame.still) context.clearRect(0, 0, original.width, original.height);
    context.drawImage(frame.still || frame.maskSnapshot ? frame.drawable : sample, 0, 0);
    drawOverlay?.(context, original.width, original.height);
  }

  function render({ depth, width, height }, backend, current, frame) {
    let low = Infinity, high = -Infinity;
    for (const value of depth) {
      if (!Number.isFinite(value)) continue;
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    if (!Number.isFinite(high)) throw new Error("The model returned no finite depth values.");
    const range = high - low || 1;
    const pixels = heatmapContext.createImageData(width, height);
    for (let index = 0; index < depth.length; index++) {
      const color = palette[Math.round(255 * (depth[index] - low) / range)] ?? palette[0];
      pixels.data.set(color, index * 4);
      pixels.data[index * 4 + 3] = 255;
    }
    heatmap.width = width;
    heatmap.height = height;
    heatmapContext.putImageData(pixels, 0, 0);
    for (const canvas of [original, map]) {
      if (canvas.width !== sample.width) canvas.width = sample.width;
      if (canvas.height !== sample.height) canvas.height = sample.height;
    }
    const overlay = frame.still ? captureRoverOverlay(frame) : current.sampleOverlay;
    drawOriginal(frame, overlay);
    renderedMaskFrame = frame.maskSnapshot ? { frame, overlay } : null;
    map.getContext("2d").drawImage(heatmap, 0, 0, map.width, map.height);
    renderedFrame = frame;
    observe?.(frame, "depth", {
      model: backend === "coreml" ? "depth-v2-small-f16-cfef6f6" : "depth-v2-small-int8-4472b73",
      backend, width, height, low, high,
    });
    comparison.dataset.frame = frame.key;
    comparison.dataset.backend = backend;
    comparison.hidden = false;
    screen.hidden = true;
    setStatus(`Relative depth · ${backend === "coreml" ? "Core ML" : "browser CPU"} · yellow near, purple far`);
  }

  function startBrowser(current) {
    setStatus("Loading browser depth");
    const worker = new Worker(new URL("../../../../vision/depth/depth.worker.js", import.meta.url), { type: "module" });
    current.worker = worker;
    current.pending = null;
    current.lastFrame = null;
    current.loadingWorker = true;
    worker.onmessage = ({ data }) => {
      if (active !== current) return;
      try {
        if (data.ready) {
          current.loadingWorker = false;
          setStatus(current.images ? "Waiting for an image" : "Waiting for depth frames");
          nextFrame(current);
          return;
        }
        const frame = current.pending;
        if (data.error && (!frame || canPresent(current, frame))) throw new Error(data.error);
        if (frame && canPresent(current, frame)) render(data, "wasm", current, frame);
        if (frame) completeFrame(current, frame);
      } catch (error) {
        fail(current, error);
      }
    };
    worker.onerror = (event) => fail(current, event.message || "The browser depth worker could not start.");
    worker.postMessage({});
  }

  original.onclick = (event) => {
    if (renderedFrame && canPresent(active, renderedFrame)) {
      selectRover(event, original, renderedFrame);
    }
  };

  let images = false;
  toggle.onclick = () => {
    if (active) {
      stop();
      status.hidden = true;
      return;
    }
    status.hidden = false;
    setStatus(images ? (getFrame() ? "Preparing image depth…" : "Waiting for an image") : "Starting live depth");
    const current = {
      abort: new AbortController(),
      ready: false,
      worker: null,
      loadingWorker: false,
      pending: null,
      lastFrame: null,
      sampleOverlay: null,
      images,
    };
    active = current;
    toggle.setAttribute("aria-pressed", "true");
    nextFrame(current);
  };

  document.addEventListener("visibilitychange", () => {
    if (active?.images && !document.hidden) nextFrame(active);
  });

  return {
    changeSource(source) {
      stop();
      images = source === "images";
      status.hidden = true;
    },
    resetVideo() {
      if (!active || active.images) return;
      clearComparison();
      setStatus("Waiting for depth frames");
      nextFrame(active);
    },
    changeImage() {
      if (!active?.images) return;
      clearComparison();
      setStatus("Preparing image depth…");
      nextFrame(active);
    },
    refreshMaskOverlay() {
      if (renderedMaskFrame) drawOriginal(renderedMaskFrame.frame, renderedMaskFrame.overlay);
    },
    refreshImageOverlay() {
      if (renderedFrame?.still && sameFrame(getFrame(), renderedFrame)) {
        drawOriginal(renderedFrame, captureRoverOverlay(renderedFrame));
      }
    },
  };
}
