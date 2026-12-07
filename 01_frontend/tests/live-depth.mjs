import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

const browser = await chromium.launch({
  channel: "chrome",
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});
try {
  const page = await browser.newPage({ permissions: ["camera"] });
  page.on("console", (message) => {
    if (message.text().startsWith("Live depth:")) console.error(message.text());
  });
  if (process.env.DEPTH_BACKEND === "wasm") {
    await page.route("**/api/vision/depth", (route) => route.fulfill({ status: 503 }));
  }
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5178");
  await page.locator("#source").selectOption("device");
  await page.locator("#video").evaluate((video) => video.readyState >= 2 ||
    new Promise((resolve) => video.addEventListener("loadeddata", resolve, { once: true })));
  await page.getByRole("button", { name: "Live depth", exact: true }).click({ timeout: 4000 });
  await page.waitForFunction(() => document.querySelector("#depthComparison").dataset.frame ||
    document.querySelector("#depthStatus").textContent.startsWith("Depth unavailable"), null, { timeout: 120000 });
  const first = await page.locator("#depthComparison").getAttribute("data-frame");
  assert.ok(first, await page.locator("#depthStatus").textContent());
  if (process.env.DEPTH_BACKEND) {
    assert.equal(await page.locator("#depthComparison").getAttribute("data-backend"), process.env.DEPTH_BACKEND);
  }
  const measuredFrames = process.env.DEPTH_BACKEND === "wasm" ? 2 : 8;
  const updateMs = await page.locator("#depthComparison").evaluate((comparison, count) => new Promise((resolve, reject) => {
    const started = performance.now();
    let frames = 0;
    const observer = new MutationObserver((changes) => {
      frames += changes.length;
      if (frames < count) return;
      clearTimeout(timeout);
      observer.disconnect();
      resolve((performance.now() - started) / frames);
    });
    const timeout = setTimeout(() => {
      observer.disconnect();
      reject(new Error("Depth stopped updating"));
    }, 90000);
    observer.observe(comparison, { attributes: true, attributeFilter: ["data-frame"] });
  }), measuredFrames);
  if (process.env.YOLO_BACKEND) {
    await page.locator("#carDetectionStatus").filter({ hasText: process.env.YOLO_BACKEND }).waitFor();
  }
  const colors = await page.locator("#depthMap").evaluate((canvas) => {
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    return new Set(Array.from(data).filter((_, index) => index % 4 === 0)).size;
  });
  assert.ok(colors > 10, "The model renders a nonuniform depth map");
  const toggle = page.getByRole("button", { name: "Live depth", exact: true });
  await toggle.click();
  assert.equal(await page.locator("#depthComparison").isHidden(), true);
  assert.equal(await page.locator("#screen").isVisible(), true);
  await toggle.click();
  await page.locator("#source").selectOption("demo");
  assert.equal(await page.locator("#depthComparison").isHidden(), true);
  console.log(`Live depth averaged ${updateMs.toFixed(0)} ms per update over ${measuredFrames} frames and cleared when disabled or the source changed`);
} finally {
  await browser.close();
}
