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

export function bindLiveDepth(video, captureRoverOverlay) {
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
  let active, animation, lastTime, drawSampleOverlay;

  function setStatus(message) {
    if (status.textContent !== message) status.textContent = message;
  }

  function stop() {
    active?.abort.abort();
    active?.worker?.terminate();
    active = null;
    cancelAnimationFrame(animation);
    lastTime = undefined;
    drawSampleOverlay = undefined;
    toggle.setAttribute("aria-pressed", "false");
    comparison.hidden = true;
    screen.hidden = false;
    delete comparison.dataset.frame;
    delete comparison.dataset.backend;
    original.width = map.width = 1;
  }

  function fail(current, error) {
    if (active !== current) return;
    console.error("Live depth:", error);
    stop();
    status.hidden = false;
    setStatus("Depth unavailable. Select Live depth to retry.");
  }

  function nextFrame(current) {
    animation = requestAnimationFrame(async () => {
      if (active !== current) return;
      if (document.hidden || video.readyState < 2 || video.seeking || video.currentTime === lastTime) {
        nextFrame(current);
        return;
      }
      lastTime = video.currentTime;
      if (sample.width !== video.videoWidth) sample.width = video.videoWidth;
      if (sample.height !== video.videoHeight) sample.height = video.videoHeight;
      try {
        sampleContext.drawImage(video, 0, 0);
        // Pair the overlay with the sampled frame before depth inference starts.
        drawSampleOverlay = captureRoverOverlay();
        if (current.worker) {
          const frame = await createImageBitmap(sample);
          if (active === current) current.worker.postMessage({ frame }, [frame]);
          else frame.close();
        } else {
          await nativeFrame(current);
        }
      } catch (error) {
        fail(current, error);
      }
    });
  }

  async function nativeFrame(current) {
    nativeContext.drawImage(sample, 0, 0, nativeInput.width, nativeInput.height);
    const jpeg = await new Promise((resolve) => nativeInput.toBlob(resolve, "image/jpeg", 0.85));
    if (active !== current) return;
    try {
      const response = await fetch("/api/vision/depth", {
        method: "POST",
        body: jpeg,
        signal: AbortSignal.any([current.abort.signal, AbortSignal.timeout(current.ready ? 5000 : 120000)]),
      });
      if (response.status === 429) {
        nextFrame(current);
        return;
      }
      if (!response.ok) throw new Error("Core ML endpoint unavailable");
      const width = Number(response.headers.get("X-Depth-Width"));
      const height = Number(response.headers.get("X-Depth-Height"));
      const depth = new Float32Array(await response.arrayBuffer());
      if (!width || !height || depth.length !== width * height) throw new Error("Invalid Core ML depth image");
      if (active !== current) return;
      current.ready = true;
      render({ depth, width, height }, "coreml");
      nextFrame(current);
    } catch {
      if (active === current) startBrowser(current);
    }
  }

  function render({ depth, width, height }, backend) {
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
    const originalContext = original.getContext("2d");
    originalContext.drawImage(sample, 0, 0);
    drawSampleOverlay?.(originalContext, original.width, original.height);
    map.getContext("2d").drawImage(heatmap, 0, 0, map.width, map.height);
    comparison.dataset.frame = lastTime;
    comparison.dataset.backend = backend;
    comparison.hidden = false;
    screen.hidden = true;
    setStatus(`Relative depth · ${backend === "coreml" ? "Core ML" : "browser CPU"} · yellow near, purple far`);
  }

  function startBrowser(current) {
    setStatus("Loading browser depth");
    const worker = new Worker(new URL("../../../../vision/depth/depth.worker.js", import.meta.url), { type: "module" });
    current.worker = worker;
    lastTime = undefined;
    worker.onmessage = ({ data }) => {
      if (active !== current) return;
      try {
        if (data.error) throw new Error(data.error);
        if (data.ready) setStatus("Waiting for depth frames");
        else render(data, "wasm");
        nextFrame(current);
      } catch (error) {
        fail(current, error);
      }
    };
    worker.onerror = (event) => fail(current, event.message || "The browser depth worker could not start.");
    worker.postMessage({});
  }

  toggle.onclick = () => {
    if (active) {
      stop();
      status.hidden = true;
      return;
    }
    status.hidden = false;
    setStatus("Starting live depth");
    const current = { abort: new AbortController(), ready: false, worker: null };
    active = current;
    toggle.setAttribute("aria-pressed", "true");
    nextFrame(current);
  };

  return (source) => {
    stop();
    toggle.hidden = source === "demo";
    status.hidden = true;
  };
}
