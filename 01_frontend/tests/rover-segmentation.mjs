import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

// Freeze YOLO boxes and wheel prompts so both models see the same crop. The
// hand-marked points and polygons use pixel coordinates on a 256 × 256 mask.
const directory = process.argv[2];
assert.ok(directory, "Pass the directory containing the three rover MOVs");
const labels = JSON.parse(await readFile(new URL("./fixtures/rover-video.json", import.meta.url)));
const modulePath = "/@fs" + fileURLToPath(new URL("../../vision/rover-tracking/rover-silhouette.js", import.meta.url));
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");
  const file = await page.evaluateHandle(() => Object.assign(document.createElement("input"), { type: "file" }));
  const results = [];
  for (const clip of new Set(labels.map((row) => row.clip))) {
    await file.setInputFiles(resolve(directory, `IMG_${clip}.MOV`));
    const rows = labels.filter((row) => row.clip === clip);
    const scores = await page.evaluate(async ({ file, rows, modulePath }) => {
      const { prepareRoverCrop } = await import("/src/features/camera/rover-mask.js");
      const { refineVideoMask } = await import(modulePath);
      const video = document.createElement("video");
      video.src = URL.createObjectURL(file.files[0]);
      await new Promise((done, fail) => { video.onloadeddata = done; video.onerror = fail; });
      const ratio = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
      const frame = {
        drawable: document.createElement("canvas"),
        width: Math.round(video.videoWidth * ratio), height: Math.round(video.videoHeight * ratio),
      };
      frame.drawable.width = frame.width;
      frame.drawable.height = frame.height;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 256;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });

      function reference(polygons) {
        ctx.clearRect(0, 0, 256, 256);
        ctx.beginPath();
        for (const points of polygons) {
          ctx.moveTo(points[0], points[1]);
          for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
          ctx.closePath();
        }
        ctx.fill("evenodd");
        ctx.stroke();
        return ctx.getImageData(0, 0, 256, 256).data;
      }

      function score(values, outline, points) {
        if (outline) {
          let intersection = 0, union = 0;
          for (let i = 0; i < values.length; i++) {
            const marked = outline[4 * i + 3] >= 128;
            if (marked && values[i]) intersection++;
            if (marked || values[i]) union++;
          }
          return { iou: intersection / union };
        }
        const hits = {};
        for (const [part, coords] of Object.entries(points)) {
          hits[part] = [];
          for (let i = 0; i < coords.length; i += 2) {
            const index = coords[i] + coords[i + 1] * 256;
            let foreground = 0;
            for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
              foreground += values[index + y * 256 + x];
            }
            hits[part].push(part === "floor" ? foreground < 13 : foreground >= 13);
          }
        }
        return hits;
      }

      const results = [];
      for (const row of rows) {
        await new Promise((done, fail) => {
          video.onseeked = done;
          video.onerror = fail;
          video.currentTime = row.time;
        });
        frame.drawable.getContext("2d").drawImage(video, 0, 0, frame.width, frame.height);
        const [x, y, width, height] = row.box;
        const wheels = row.wheels.map(([x, y]) => ({ x, y }));
        const { input, headers, crop, prompt } = prepareRoverCrop(frame, { x, y, width, height }, wheels);
        const body = await new Promise((done) => input.toBlob(done, "image/jpeg", 0.92));
        ctx.drawImage(input, 0, 0, 256, 256);
        const image = ctx.getImageData(0, 0, 256, 256);
        const outline = row.outlines && reference(row.outlines);
        for (const endpoint of ["mask", "mask-edgesam"]) {
          const response = await fetch("/api/vision/" + endpoint, { method: "POST", body, headers });
          if (!response.ok) throw new Error(`${endpoint} returned ${response.status}`);
          const raw = new Float32Array(await response.arrayBuffer());
          if (raw.length !== 256 * 256) throw new Error("Unexpected mask size");
          const refined = refineVideoMask(raw, image, prompt, crop);
          results.push({
            endpoint, additional: row.additional,
            raw: score(raw, outline, row.points), refined: score(refined, outline, row.points),
          });
        }
      }
      URL.revokeObjectURL(video.src);
      return results;
    }, { file, rows, modulePath });
    results.push(...scores);
  }

  for (const endpoint of ["mask", "mask-edgesam"]) {
    const name = endpoint === "mask" ? "MobileSAM" : "EdgeSAM";
    for (const stage of ["raw", "refined"]) {
      const data = results.filter((item) => item.endpoint === endpoint);
      const shapes = data.filter((item) => Number.isFinite(item[stage].iou));
      const average = (rows) => rows.reduce((sum, item) => sum + item[stage].iou, 0) / rows.length;
      const mean = average(shapes);
      const original = average(shapes.filter((item) => !item.additional));
      const additional = average(shapes.filter((item) => item.additional));
      const counts = ["tire", "chassis", "wing", "floor"].map((part) => {
        const hits = data.flatMap((item) => item[stage][part] ?? []);
        return `${part} ${hits.filter(Boolean).length}/${hits.length}`;
      });
      console.log(`${name} ${stage} · mean IoU ${mean.toFixed(3)} on ${shapes.length} masks` +
        ` (initial ${original.toFixed(3)}, additional ${additional.toFixed(3)}) · ${counts.join(" · ")}`);
      if (stage === "refined") assert.ok(mean > 0.8, name + " mean IoU below the video regression threshold");
    }
  }
} finally {
  await browser.close();
}
