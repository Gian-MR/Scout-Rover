// Compare native inputs without changing the model, crop, or color space.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "@playwright/test";

const paths = process.argv.slice(2);
assert.ok(paths.length, "Pass local test JPEGs");
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");
  const malformed = await page.evaluate(async () => {
    const body = new Blob([new Uint8Array(4)], { type: "application/x-scout-rgba" });
    const send = async (path) => (await fetch("/api/vision/" + path, { method: "POST", body })).status;
    return [await send("yolo"), await send("depth")];
  });
  assert.deepEqual(malformed, [413, 415]);
  const timings = [];
  let compared = 0;
  for (const path of paths) {
    const { same, detected, elapsed } = await page.evaluate(async (jpeg) => {
      const image = new Image();
      image.src = "data:image/jpeg;base64," + jpeg;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 640;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.fillStyle = "#727272";
      ctx.fillRect(0, 0, 640, 640);
      const scale = 640 / Math.max(image.width, image.height);
      const w = Math.round(image.width * scale), h = Math.round(image.height * scale);
      ctx.drawImage(image, Math.floor((640 - w) / 2), Math.floor((640 - h) / 2), w, h);
      const elapsed = [];
      async function detect(raw) {
        const t = performance.now();
        const body = raw ? new Blob([ctx.getImageData(0, 0, 640, 640).data], { type: "application/x-scout-rgba" })
          : await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
        const response = await fetch("/api/vision/yolo", { method: "POST", body });
        if (!response.ok) throw new Error("YOLO returned " + response.status);
        const values = new Float32Array(await response.arrayBuffer());
        elapsed.push(performance.now() - t);
        return values;
      }
      const png = await detect(false), raw = await detect(true);
      return { same: png.length === 1800 && raw.length === png.length && png.every((v, i) => v === raw[i]),
        detected: png[4] >= 0.25, elapsed };
    }, (await readFile(path)).toString("base64"));
    assert.ok(same, "Native detection output differs for " + path);
    if (detected) compared++;
    timings.push(elapsed);
  }
  assert.ok(compared, "Include a positive detection");
  const average = (index) => timings.slice(1).reduce((total, t) => total + t[index], 0) / (timings.length - 1);
  console.log(paths.length + " identical native outputs including " + compared + " positive detections");
  if (timings.length > 1) console.log("Warm PNG " + average(0).toFixed(1) + " ms, RGBA " + average(1).toFixed(1) + " ms");
} finally {
  await browser.close();
}
