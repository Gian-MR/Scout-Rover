import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";

// Keyboard marking, cancel, a server without the grid worker, and phone width.
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const detection = new Float32Array(300 * 6);
  detection.set([128, 224, 512, 416, 0.9, 0]);
  await page.route("**/api/vision/yolo", (route) => route.fulfill({
    body: Buffer.from(detection.buffer), contentType: "application/octet-stream",
  }));
  await page.route("**/api/vision/grid", (route) => route.fulfill({ status: 404, contentType: "text/html", body: "<p>Missing</p>" }));
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext("2d");
      setInterval(() => {
        ctx.fillStyle = ctx.fillStyle === "#334433" ? "#334434" : "#334433";
        ctx.fillRect(0, 0, 640, 360);
      }, 33);
      return canvas.captureStream(30);
    };
  });
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");
  const panel = page.locator("#floorPanel"), dialog = page.locator("#floorDialog");
  await expect(panel).toBeHidden();
  await page.locator("#source").selectOption("device");
  await expect(panel).toBeVisible();
  await expect(page.locator("#carDetectionStatus")).toContainText("Car detected", { timeout: 20000 });

  await page.locator("#floorSetup").click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(panel).toHaveAttribute("data-state", "idle");

  await page.locator("#floorSetup").click();
  assert.ok(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth), "The dialog must fit a phone");
  const start = page.locator("#floorStart");
  await expect(start).toBeDisabled();
  await page.keyboard.press("Enter");
  for (const key of ["ArrowRight", "ArrowDown", "ArrowLeft"]) {
    for (let i = 0; i < 4; i++) await page.keyboard.press(`Shift+${key}`);
    await page.keyboard.press("Enter");
  }
  await expect(page.locator("#floorPrompt")).toHaveText("Ready to track");
  await page.screenshot({ path: "test-results/floor-dialog-phone.png" });
  await page.locator("#floorUndo").click();
  await expect(start).toBeDisabled();
  await page.locator("#floorCorners").focus();
  await page.keyboard.press("Enter");
  await start.click();
  await expect(panel).toHaveAttribute("data-state", "lost");
  await expect(page.locator("#floorStatus")).toHaveText("Floor tracking needs the local station server.");
  await page.locator("#source").selectOption("demo");
  await expect(panel).toBeHidden();
  assert.deepEqual(errors, []);
  console.log("Floor dialog checks passed");
} finally {
  await browser.close();
}
