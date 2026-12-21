import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readSession, sessionReport } from "../src/features/session/recorder.js";

const browser = await chromium.launch({ channel: "chrome", args: [
  "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
] });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, permissions: ["camera"] });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const detection = new Float32Array(300 * 6);
  detection.set([128, 224, 512, 416, 0.9, 0]);
  await page.route("**/api/vision/yolo", (route) => route.fulfill({ body: Buffer.from(detection.buffer) }));
  await page.route("**/api/vision/depth", (route) => route.fulfill({
    headers: { "X-Depth-Width": "2", "X-Depth-Height": "1" },
    body: Buffer.from(new Float32Array([0, 1]).buffer),
  }));
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");
  const ui = (id) => page.locator("#" + id);
  await ui("source").selectOption("device");
  await expect(ui("carDetectionStatus")).toContainText("Car detected");
  await ui("sessionPanel").locator("summary").click();
  await ui("recordOverlays").check();
  await ui("recordVideo").check();
  await ui("recordSession").click();
  await ui("liveDepth").click();
  await expect(ui("depthComparison")).toBeVisible();
  await expect(ui("sessionCount")).toHaveText(/[1-9]\d+ frames/);
  await ui("recordSession").click();
  await expect(ui("sessionReview")).toBeVisible();
  await expect(ui("sessionStatus")).toContainText("p95");
  const download = async (button) => {
    const waiting = page.waitForEvent("download");
    await ui(button).click();
    return readFile(await (await waiting).path());
  };
  const video = await download("saveVideo");
  assert.ok(video.length > 1000);
  const file = await download("saveSession");
  const data = readSession(file.toString());
  assert.ok(sessionReport(data).depth.count > 0);
  assert.ok(data.frames.some((f) => f.observations.some((o) =>
    o.kind === "tracking" && o.overlay?.candidates?.length && o.model && o.backend)));
  assert.ok(await ui("sessionPanel").evaluate((el) => el.scrollWidth <= el.clientWidth));
  const summary = await ui("sessionStatus").textContent();
  await ui("clearSession").click();
  await expect(ui("saveVideo")).toBeHidden();
  await ui("sessionFile").setInputFiles({ name: "bad.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await expect(ui("sessionStatus")).toContainText("Could not open");
  await ui("sessionFile").setInputFiles({ name: "review.json", mimeType: "application/json", buffer: file });
  await expect(ui("sessionStatus")).toHaveText(summary);
  await ui("sessionFrame").press("End");
  await expect(ui("frameReadout")).toContainText("Frame " + data.frames.length + " of");
  await ui("source").selectOption("demo");
  await expect(ui("sessionPanel")).toBeVisible();
  await ui("clearSession").click();
  await expect(ui("sessionPanel")).toBeHidden();
  assert.deepEqual(errors, []);
  console.log("Local metadata, silent video, review, invalid import and deletion passed.");
} finally {
  await browser.close();
}
