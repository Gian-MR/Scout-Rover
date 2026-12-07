import { $ } from "../../shared/dom.js";

// Samples of the Inferno color map, ordered from far to near.
const inferno = [
  [0, 0, 4], [22, 11, 57], [66, 10, 104], [106, 23, 110],
  [147, 38, 103], [188, 55, 84], [221, 81, 58], [243, 116, 28],
  [252, 165, 10], [246, 215, 70], [252, 255, 164],
];
const palette = Array.from({ length: 256 }, (_, index) => {
  const position = index * (inferno.length - 1) / 255;
  const low = Math.floor(position), high = Math.ceil(position);
  return inferno[low].map((color, channel) => color + (inferno[high][channel] - color) * (position - low));
});

export function bindLiveDepth(video) {
  const toggle = $("liveDepth");
  const comparison = $("depthComparison");
  const status = $("depthStatus");
  const screen = $("screen");
  const original = $("depthOriginal");
  const map = $("depthMap");
  const sample = document.createElement("canvas");
  const sampleContext = sample.getContext("2d");
  const heatmap = document.createElement("canvas");
  const heatmapContext = heatmap.getContext("2d");
  let worker, animation, lastTime;

  function setStatus(message) {
    if (status.textContent !== message) status.textContent = message;
  }

  function stop() {
    worker?.terminate();
    worker = null;
    cancelAnimationFrame(animation);
    lastTime = undefined;
    toggle.setAttribute("aria-pressed", "false");
    comparison.hidden = true;
    screen.hidden = false;
    delete comparison.dataset.frame;
    original.width = map.width = 1;
  }

  function fail(current, error) {
    if (worker !== current) return;
    console.error("Live depth:", error);
    stop();
    status.hidden = false;
    setStatus("Depth unavailable. Select Live depth to retry.");
  }

  function nextFrame(current) {
    animation = requestAnimationFrame(async () => {
      if (worker !== current) return;
      if (document.hidden || video.readyState < 2 || video.seeking || video.currentTime === lastTime) {
        nextFrame(current);
        return;
      }
      lastTime = video.currentTime;
      sample.width = video.videoWidth;
      sample.height = video.videoHeight;
      try {
        sampleContext.drawImage(video, 0, 0);
        const frame = await createImageBitmap(sample);
        if (worker === current) current.postMessage({ frame }, [frame]);
        else frame.close();
      } catch (error) {
        fail(current, error);
      }
    });
  }

  function render({ depth, width, height }) {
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
    original.getContext("2d").drawImage(sample, 0, 0);
    map.getContext("2d").drawImage(heatmap, 0, 0, map.width, map.height);
    comparison.dataset.frame = lastTime;
    comparison.hidden = false;
    screen.hidden = true;
    setStatus("Relative depth · yellow near, purple far");
  }

  toggle.onclick = () => {
    if (worker) {
      stop();
      status.hidden = true;
      return;
    }
    status.hidden = false;
    setStatus("Loading Depth Anything");
    let current;
    try {
      current = new Worker(new URL("../../../../vision/depth/depth.worker.js", import.meta.url), { type: "module" });
      worker = current;
      toggle.setAttribute("aria-pressed", "true");
      current.onmessage = ({ data }) => {
        if (worker !== current) return;
        try {
          if (data.error) throw new Error(data.error);
          if (data.ready) setStatus("Waiting for depth frames");
          else render(data);
          nextFrame(current);
        } catch (error) {
          fail(current, error);
        }
      };
      current.onerror = (error) => fail(current, error.message);
      current.postMessage({});
    } catch (error) {
      fail(current ?? null, error);
    }
  };

  return (source) => {
    stop();
    toggle.hidden = source === "demo";
    status.hidden = true;
  };
}
