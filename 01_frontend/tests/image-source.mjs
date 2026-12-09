import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const folder = await mkdtemp(join(tmpdir(), "scout-rover-images-"));
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 850 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5178");

  async function png(name, color, width, height, { withTag = false, withWheels = false } = {}) {
    const base64 = await page.evaluate(async ({ color, width, height, withTag, withWheels }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      context.fillStyle = color;
      context.fillRect(0, 0, width, height);
      if (withWheels) {
        context.fillStyle = "#c0c0c0";
        context.fillRect(width * 0.18, height * 0.18, width * 0.64, height * 0.64);
        context.fillStyle = "#242526";
        for (const [x, y] of [[0.30, 0.32], [0.68, 0.32], [0.68, 0.68], [0.30, 0.68]]) {
          context.beginPath();
          context.ellipse(x * width, y * height, 13, 10, 0, 0, 2 * Math.PI);
          context.fill();
        }
      }
      if (withTag) {
        const tag = new Image();
        tag.src = "/rover-tag.svg";
        await tag.decode();
        context.drawImage(tag, 46, 142, 100, 100);
      }
      return canvas.toDataURL().split(",")[1];
    }, { color, width, height, withTag, withWheels });
    return { name, mimeType: "image/png", buffer: Buffer.from(base64, "base64") };
  }

  const first = await png("photo2.png", "red", 192, 384, { withTag: true });
  const second = await png("photo10.png", "blue", 320, 160, { withWheels: true });
  await mkdir(join(folder, "nested"));
  await writeFile(join(folder, first.name), first.buffer);
  await writeFile(join(folder, "nested", second.name), second.buffer);
  await writeFile(join(folder, "nested", "broken.png"), "invalid image");
  await writeFile(join(folder, "notes.txt"), "ignored");

  const source = page.locator("#source");
  const files = page.locator("#imageFiles");
  const next = page.getByRole("button", { name: "Next image" });
  const previous = page.getByRole("button", { name: "Previous image" });
  const position = page.locator("#imagePosition");
  const waitForPhoto = (name) => position.filter({ hasText: name }).waitFor();

  let locateRequests = 0;
  const firstLocate = page.waitForRequest("**/api/vision/locate-anything");
  const releaseLocate = Promise.withResolvers();
  await page.route("**/api/vision/locate-anything", async (route) => {
    const call = ++locateRequests;
    if (call === 1) await releaseLocate.promise;
    const boxes = call === 1 ? [] : [{ x: 0.2, y: 0.2, width: 0.6, height: 0.6, confidence: 0.9 }];
    await route.fulfill({ json: { boxes } });
  });

  await source.selectOption("images", { timeout: 3000 });
  const locate = page.getByRole("button", { name: "LocateAnything" });
  await locate.click();
  await files.setInputFiles([second, first]);
  await waitForPhoto("photo2.png · 1 of 2");
  assert.equal(await previous.isDisabled(), true);
  await firstLocate;
  const tagToggle = page.getByRole("checkbox", { name: "Enable AprilTag telemetry" });
  const tagStatus = page.locator('[data-tag-field="status"]');
  assert.equal(await tagToggle.isChecked(), false);
  assert.equal(await tagStatus.textContent(), "Off");
  await tagToggle.check();
  await tagStatus.filter({ hasText: "Tag 0 visible" }).waitFor();
  assert.equal(await page.locator("#trackLabel").textContent(), "No rover lock");

  const screen = page.locator("#screen");
  const bounds = await screen.boundingBox();
  await screen.click({ position: { x: 5, y: bounds.height * 0.5 } });
  assert.equal(await page.locator("#coords").textContent(), "—");
  await screen.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
  const goal = await page.locator("#coords").textContent();
  assert.notEqual(goal, "—");
  await next.click();
  releaseLocate.resolve();
  await waitForPhoto("photo10.png · 2 of 2");
  assert.equal(await next.isDisabled(), true);
  assert.equal(await page.locator("#coords").textContent(), "—");
  const carStatus = page.locator("#carDetectionStatus");
  await carStatus.filter({ hasText: "Car detected · click your rover to lock" }).waitFor();
  const skeletonPixels = () => page.locator("#overlay").evaluate((canvas) => {
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] === 139 && data[i + 1] === 220 && data[i + 2] === 255 && data[i + 3] === 255) count++;
    }
    return count;
  });
  const initialSkeletonPixels = await skeletonPixels();
  assert.ok(initialSkeletonPixels > 0, "The detected car has a wheel skeleton");
  await screen.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
  await carStatus.filter({ hasText: "Rover locked" }).waitFor();
  assert.equal(await skeletonPixels(), initialSkeletonPixels, "Locking the car preserves its wheel skeleton");
  assert.equal(await page.locator("#coords").textContent(), "—", "Selecting a detection does not place a goal");
  await screen.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
  await carStatus.filter({ hasText: "Car detected · click your rover to lock" }).waitFor();
  assert.ok(await skeletonPixels() > 0, "Releasing the lock preserves the wheel skeleton");
  assert.equal(await page.locator("#coords").textContent(), "—", "Releasing the lock does not place a goal");
  await screen.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
  await carStatus.filter({ hasText: "Rover locked" }).waitFor();
  await tagToggle.uncheck();
  assert.equal(await tagStatus.textContent(), "Off");
  await page.waitForTimeout(2200);
  assert.equal(locateRequests, 2, "The detector runs once per displayed photo");
  assert.match(await carStatus.textContent(), /Rover locked/);
  await previous.click();
  await waitForPhoto("photo2.png · 1 of 2");
  assert.equal(await page.locator("#coords").textContent(), goal);
  await page.getByRole("button", { name: "YOLO MAE" }).click();
  await page.locator("#carDetectionStatus").filter({ hasText: /Core ML|browser CPU/i }).waitFor();
  assert.equal(await page.locator("#trackLabel").textContent(), "No rover lock");

  let depthRequests = 0;
  const firstDepth = page.waitForRequest("**/api/vision/depth");
  const releaseDepth = Promise.withResolvers();
  const depthHeaders = { "X-Depth-Width": "2", "X-Depth-Height": "2" };
  const depthBody = Buffer.from(new Float32Array([0, 1, 0.25, 0.5]).buffer);
  await page.route("**/api/vision/depth", async (route) => {
    if (++depthRequests === 1) await releaseDepth.promise;
    await route.fulfill({ headers: depthHeaders, body: depthBody });
  });

  const depth = page.getByRole("button", { name: "Live depth", exact: true });
  const comparison = page.locator("#depthComparison");
  await depth.click();
  await firstDepth;
  await next.click();
  assert.equal(await comparison.isHidden(), true);
  releaseDepth.resolve();
  await comparison.waitFor();
  const samplePixel = () => page.locator("#depthOriginal").evaluate((canvas) =>
    [...canvas.getContext("2d").getImageData(1, 1, 1, 1).data]);
  assert.deepEqual(await samplePixel(), [0, 0, 255, 255], "Depth shows the current photo after a late reply");
  await page.waitForTimeout(350);
  assert.equal(depthRequests, 2);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Expand camera" }).click();
  await page.locator(".viewer.is-expanded").waitFor();
  await previous.click();
  await waitForPhoto("photo2.png · 1 of 2");
  await comparison.waitFor();
  assert.deepEqual(await samplePixel(), [255, 0, 0, 255]);
  await page.getByRole("button", { name: "Exit fullscreen" }).click();
  await depth.click();
  await page.setViewportSize({ width: 960, height: 850 });
  await page.locator("#imageFolder").setInputFiles(folder);
  await waitForPhoto("photo10.png · 1 of 2");
  await next.click();
  await waitForPhoto("photo2.png · 2 of 2");
  assert.equal(await next.isDisabled(), true);
  await files.setInputFiles({ name: "unreadable.png", mimeType: "image/png", buffer: Buffer.from("invalid image") });
  await page.locator("#imageStatus").filter({ hasText: "No readable images found" }).waitFor();
  assert.match(await position.textContent(), /photo2.png · 2 of 2/);
  await files.setInputFiles(first);
  await waitForPhoto("photo2.png · 1 of 1");
  assert.equal(await next.isDisabled(), true);
  await page.unroute("**/api/vision/locate-anything");
  const closingRequest = page.waitForRequest("**/api/vision/locate-anything");
  const releaseClosingRequest = Promise.withResolvers();
  await page.route("**/api/vision/locate-anything", async (route) => {
    await releaseClosingRequest.promise;
    await route.fulfill({ json: { boxes: [{ x: 0.2, y: 0.2, width: 0.6, height: 0.6 }] } });
  });
  await locate.click();
  await closingRequest;
  await source.selectOption("demo");
  releaseClosingRequest.resolve();
  assert.equal(await page.locator("#imageToolbar").isHidden(), true);
  assert.equal(await page.locator("#stillImage").isHidden(), true);
  assert.equal(await page.locator("#carDetectionStatus").isHidden(), true);
  assert.deepEqual(errors, []);
  console.log("Image import, navigation, annotations, AprilTag, YOLO, LocateAnything integration, depth, fullscreen and cleanup validated");
} finally {
  await browser.close();
  await rm(folder, { recursive: true, force: true });
}
