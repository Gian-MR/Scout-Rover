import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const files = process.argv.slice(2);
assert.ok(files.length, "Pass one or more labeled rover JPEGs");
const images = await Promise.all(files.map(async (name) => (await readFile(name)).toString("base64")));
const modulePath = "/@fs" + fileURLToPath(new URL("../../vision/yolo/inference/rc-car-detector.js", import.meta.url));
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");
  async function detections() {
    return page.evaluate(async ({ images, modulePath }) => {
      const { createRcCarDetector } = await import(modulePath);
      const detector = createRcCarDetector();
      const results = [];
      for (const image of images) {
        const frame = new Image();
        frame.src = "data:image/jpeg;base64," + image;
        await frame.decode();
        const start = performance.now();
        const boxes = await detector.detect(frame);
        results.push({ boxes, milliseconds: performance.now() - start });
      }
      return results;
    }, { images, modulePath });
  }

  const nativeResponse = page.waitForResponse((response) => response.url().endsWith("/api/vision/yolo"), { timeout: 120000 });
  const [native, response] = await Promise.all([detections(), nativeResponse]);
  assert.equal(response.status(), 200);
  assert.equal(response.request().headers()["content-type"], "application/x-scout-rgba");
  await page.route("**/api/vision/yolo", (route) => route.fulfill({ status: 503 }));
  const baseline = await detections();

  function iou(a, b) {
    const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
    const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    const intersection = width * height;
    return intersection / (a.width * a.height + b.width * b.height - intersection);
  }

  let compared = 0;
  for (let index = 0; index < files.length; index++) {
    const reference = baseline[index].boxes[0];
    if (!reference) continue;
    assert.ok(native[index].boxes.some((box) => iou(reference, box) > 0.8),
      `Core ML should match the main browser detection in ${files[index]}`);
    compared++;
  }
  assert.ok(compared, "The baseline must detect a rover in at least one image");
  const timing = (results) => {
    const warmed = results.slice(1);
    return warmed.length ? (warmed.reduce((sum, sample) => sum + sample.milliseconds, 0) / warmed.length).toFixed(1) : "n/a";
  };
  console.log(`YOLO matched ${compared}/${compared} browser detections across ${files.length} images. Warm frame averages: Core ML ${timing(native)} ms, browser ${timing(baseline)} ms.`);
} finally {
  await browser.close();
}
