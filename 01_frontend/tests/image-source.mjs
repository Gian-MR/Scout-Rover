import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";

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

  const detectionRows = (boxes = []) => {
    const result = new Float32Array(300 * 6);
    result.set(boxes);
    return Buffer.from(result.buffer);
  };
  const car = [128, 224, 512, 416, 0.9, 0];
  let yoloRequests = 0;
  const firstYolo = page.waitForRequest("**/api/vision/yolo");
  const releaseYolo = Promise.withResolvers();
  await page.route("**/api/vision/yolo", async (route) => {
    const call = ++yoloRequests;
    if (call === 1) await releaseYolo.promise;
    await route.fulfill({ body: detectionRows(call === 1 ? [] : car) });
  });

  await source.selectOption("images", { timeout: 3000 });
  const yolo = page.getByRole("button", { name: "YOLO MAE" });
  const skeleton = page.getByRole("button", { name: "Rover skeleton" });
  const mask = page.getByRole("button", { name: "Rover mask" });
  await files.setInputFiles([second, first]);
  await waitForPhoto("photo2.png · 1 of 2");
  assert.equal(await previous.isDisabled(), true);
  await firstYolo;
  const tagToggle = page.getByRole("button", { name: "AprilTag", exact: true });
  const tagStatus = page.locator('[data-tag-field="status"]');
  assert.equal(await tagToggle.getAttribute("aria-pressed"), "false");
  assert.equal(await tagStatus.textContent(), "Off");
  await tagToggle.click();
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
  releaseYolo.resolve();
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
  await tagToggle.click();
  assert.equal(await tagStatus.textContent(), "Off");
  await page.waitForTimeout(2200);
  assert.equal(yoloRequests, 2, "The detector runs once per displayed photo");
  assert.match(await carStatus.textContent(), /Rover locked/);
  await previous.click();
  await waitForPhoto("photo2.png · 1 of 2");
  assert.equal(await page.locator("#coords").textContent(), goal);
  await yolo.click();
  assert.equal(await skeleton.getAttribute("aria-pressed"), "false");
  assert.equal(await mask.getAttribute("aria-pressed"), "false");
  await skeleton.click();
  assert.equal(await yolo.getAttribute("aria-pressed"), "true");
  await page.locator("#carDetectionStatus").filter({ hasText: /Core ML|browser CPU/i }).waitFor();
  assert.equal(await page.locator("#trackLabel").textContent(), "No rover lock");

  let depthRequests = 0, depthBusy = false;
  const firstDepth = page.waitForRequest("**/api/vision/depth");
  const releaseDepth = Promise.withResolvers();
  const depthHeaders = { "X-Depth-Width": "2", "X-Depth-Height": "2" };
  const depthBody = Buffer.from(new Float32Array([0, 1, 0.25, 0.5]).buffer);
  await page.route("**/api/vision/depth", async (route) => {
    if (++depthRequests === 1) await releaseDepth.promise;
    if (depthBusy) return route.fulfill({ status: 429 });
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
  depthBusy = true;
  const beforeBusy = depthRequests;
  await depth.click();
  await expect.poll(() => depthRequests, { message: "A busy Core ML retries the current photo", timeout: 3000 })
    .toBeGreaterThan(beforeBusy + 1);
  await page.waitForTimeout(600);
  assert.ok(depthRequests <= beforeBusy + 8, "Depth waits between retries");
  await page.waitForResponse("**/api/vision/depth");
  await depth.click();
  const stopped = depthRequests;
  await page.waitForTimeout(400);
  assert.equal(depthRequests, stopped, "Stopping depth cancels the retry");
  await depth.click();
  await expect.poll(() => depthRequests).toBeGreaterThan(stopped);
  depthBusy = false;
  await comparison.waitFor({ timeout: 3000 });
  await depth.click();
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
  const maskPixels = (selector) => page.locator(selector).evaluate((canvas) => {
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    return pixels.some((pixel, i) => i % 4 === 0 && pixel === 255 && pixels[i + 1] === 205 &&
      pixels[i + 2] === 107 && pixels[i + 3] > 0);
  });
  const maskBody = Buffer.from(new Float32Array(16).fill(1).buffer);
  const releaseMask = Promise.withResolvers();
  let maskRequests = 0;
  await page.route("**/api/vision/mask", async (route) => {
    const headers = route.request().headers();
    const [left, top, right, bottom] = headers["x-rover-box"].split(",").map(Number);
    const points = (headers["x-rover-wheels"] ?? "").split(",").map(Number);
    assert.equal(points.length, 8, "The mask request includes four wheel hints");
    for (let i = 0; i < points.length; i += 2) {
      assert.ok(points[i] > left && points[i] < right && points[i + 1] > top && points[i + 1] < bottom,
        "Wheel hints are expressed in crop coordinates");
    }
    if (++maskRequests === 1) await releaseMask.promise;
    await route.fulfill({ headers: { "X-Mask-Width": "4", "X-Mask-Height": "4" }, body: maskBody });
  });
  await files.setInputFiles([first, second]);
  await waitForPhoto("photo2.png · 1 of 2");
  await next.click();
  await waitForPhoto("photo10.png · 2 of 2");
  await carStatus.filter({ hasText: "Car detected" }).waitFor();
  await mask.click();
  await tagToggle.click();
  const firstMask = page.waitForRequest("**/api/vision/mask");
  await screen.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
  await firstMask;
  await screen.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
  releaseMask.resolve();
  assert.equal(await maskPixels("#overlay"), false, "Unlocking clears a pending mask");
  const maskResponse = page.waitForResponse("**/api/vision/mask");
  await screen.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
  await maskResponse;
  await page.locator("#maskStatus").filter({ hasText: "Core ML", hasNotText: "starting" }).waitFor();
  await expect.poll(() => maskPixels("#overlay")).toBe(true);
  await depth.click();
  await comparison.waitFor();
  assert.equal(await maskPixels("#depthOriginal"), true);
  for (const button of [yolo, skeleton, mask, depth, tagToggle]) {
    assert.equal(await button.getAttribute("aria-pressed"), "true");
  }
  await page.locator("#depthOriginal").click();
  await carStatus.filter({ hasText: "Car detected · click your rover to lock" }).waitFor();
  assert.equal(await maskPixels("#depthOriginal"), false, "The depth view can release the lock");
  await skeleton.click();
  assert.equal(await skeleton.getAttribute("aria-pressed"), "false");
  const depthMask = page.waitForResponse("**/api/vision/mask");
  await page.locator("#depthOriginal").click();
  await depthMask;
  await page.locator("#maskStatus").filter({ hasText: "Core ML" }).waitFor();
  await expect.poll(() => maskPixels("#depthOriginal"), { message: "The depth view can lock a rover" }).toBe(true);

  const maskModel = page.getByLabel("Mask model");
  const maskStatus = page.locator("#maskStatus");
  const releaseEdgeMask = Promise.withResolvers();
  const edgeRequest = page.waitForRequest("**/api/vision/mask-edgesam");
  await page.route("**/api/vision/mask-edgesam", async (route) => {
    await releaseEdgeMask.promise;
    await route.fulfill({ headers: { "X-Mask-Width": "4", "X-Mask-Height": "4" }, body: Buffer.alloc(64) });
  });
  await expect(maskModel).toHaveValue("mobilesam");
  await maskModel.selectOption("edgesam");
  await edgeRequest;
  await expect(maskStatus).toHaveText("EdgeSAM-3x · starting Core ML");
  assert.equal(await maskPixels("#depthOriginal"), false, "Switching models clears the previous outline");
  const switchedBack = page.waitForResponse("**/api/vision/mask");
  await maskModel.selectOption("mobilesam");
  await switchedBack;
  releaseEdgeMask.resolve();
  await expect(maskStatus).toHaveText("MobileSAM · Core ML");
  await expect.poll(() => maskPixels("#depthOriginal")).toBe(true);
  await expect(carStatus).toContainText("Rover locked");

  await skeleton.click();
  await yolo.click();
  assert.equal(await mask.getAttribute("aria-pressed"), "false");
  assert.equal(await skeleton.getAttribute("aria-pressed"), "false");
  assert.equal(await depth.getAttribute("aria-pressed"), "true");
  assert.equal(await tagToggle.getAttribute("aria-pressed"), "true");
  assert.equal(await maskPixels("#depthOriginal"), false);

  await page.unroute("**/api/vision/yolo");
  const closingRequest = page.waitForRequest("**/api/vision/yolo");
  const releaseClosingRequest = Promise.withResolvers();
  await page.route("**/api/vision/yolo", async (route) => {
    await releaseClosingRequest.promise;
    await route.fulfill({ body: detectionRows(car) });
  });
  await mask.click();
  assert.equal(await yolo.getAttribute("aria-pressed"), "true");
  assert.equal(await skeleton.getAttribute("aria-pressed"), "false");
  await closingRequest;
  await source.selectOption("demo");
  releaseClosingRequest.resolve();
  assert.equal(await page.locator("#imageToolbar").isHidden(), true);
  assert.equal(await page.locator("#stillImage").isHidden(), true);
  assert.equal(await page.locator("#carDetectionStatus").isHidden(), true);
  assert.equal(await page.locator("#maskStatus").isHidden(), true);

  const goalTool = page.locator("#goal"), blockTool = page.locator("#block"), removeTool = page.locator("#removeBarrier");
  const drawObstacle = async () => {
    await blockTool.click();
    await screen.scrollIntoViewIfNeeded();
    const { x, y, width, height } = await screen.boundingBox();
    await page.mouse.move(x + width * 0.48, y + height * 0.3);
    await page.mouse.down();
    await page.mouse.move(x + width * 0.52, y + height * 0.35);
    await page.mouse.up();
  };
  const demoGoal = "Course view. Click to place a goal. Use arrow keys and Enter to place with keyboard.";
  await expect(screen).toHaveAttribute("aria-label", demoGoal);
  await drawObstacle();
  await expect(screen).toHaveAttribute("aria-label", "Course view. Drag to draw an obstacle. With the keyboard, use arrows to move and Enter to set each corner.");
  await removeTool.click();
  await expect(screen).toHaveAttribute("aria-label", "Course view. Click an obstacle to remove it. Use arrow keys and Enter to remove with keyboard.");
  await page.locator("#waypoint").click();
  await expect(screen).toHaveAttribute("aria-label", "Course view. Click or use arrows and Enter to append a waypoint.");
  await source.selectOption("images");
  const cameraGoal = /^Camera view\. Click a detected car to lock.*place a goal/;
  await expect(screen).toHaveAttribute("aria-label", cameraGoal);
  await files.setInputFiles(first);
  await waitForPhoto("photo2.png · 1 of 1");
  await expect(screen).toHaveAttribute("aria-label", cameraGoal);
  await drawObstacle();
  await expect(screen).toHaveAttribute("aria-label", /^Camera view\. Drag to draw an obstacle(?!.*car)/);
  await removeTool.click();
  await expect(screen).toHaveAttribute("aria-label", /^Camera view\. Click a detected car to lock.*obstacle to remove/);
  await goalTool.click();
  await expect(screen).toHaveAttribute("aria-label", cameraGoal);
  await source.selectOption("demo");
  await expect(screen).toHaveAttribute("aria-label", demoGoal);
  assert.deepEqual(errors, []);
  console.log("Image import, navigation, annotations, AprilTag, YOLO, Core ML masks, independent controls, depth, fullscreen and cleanup validated");
} finally {
  await browser.close();
  await rm(folder, { recursive: true, force: true });
}
