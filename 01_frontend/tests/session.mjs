import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { decodeDepth, readSession, sessionReport } from "../src/features/session/recorder.js";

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
  await ui("recordDepth").check();
  await ui("recordVideo").check();
  await ui("recordSession").click();
  await ui("liveDepth").click();
  await expect(ui("depthComparison")).toBeVisible();
  await expect(ui("sessionCount")).toHaveText(/[1-9]\d+ frames/);
  await expect(ui("sessionCount")).toHaveText(/[3-9]\d frames/);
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
  const depth = data.frames.flatMap((row) => row.observations).find((obs) => obs.depthF32LE);
  assert.deepEqual([...decodeDepth(depth)], [0, 1]);
  await expect(ui("sessionPreview")).toHaveAttribute("data-view", "camera");
  await expect(ui("previewCaption")).toContainText("Approximate");
  await ui("reviewDepth").click();
  await expect(ui("sessionPreview")).toHaveAttribute("data-view", "depth");
  await expect(ui("frameReadout")).toContainText("depth");
  await ui("reviewDepth").click();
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
  await expect(ui("sessionPreview")).toHaveAttribute("data-view", "diagram");
  await ui("reviewFile").setInputFiles({ name: "camera.webm", mimeType: "video/webm", buffer: video });
  await expect(ui("sessionPreview")).toHaveAttribute("data-view", "camera");
  await ui("sessionFrame").press("End");
  await expect(ui("frameReadout")).toContainText("Frame " + data.frames.length + " of");
  await ui("clearSession").click();
  const original = { name: "original.webm", mimeType: "video/webm", buffer: video };
  // An original clip is local to one pass, even on a repeated timestamp.
  const pass = data.frames.find((row) => row.observations.some((o) => o.kind === "tracking"));
  const fixture = { ...data, video: false, frames: [1, 2].map((epoch) => ({
    ...pass, id: { ...pass.id, epoch, source: "clip", mediaMs: 200 },
  })) };
  await ui("sessionFile").setInputFiles({ name: "clip.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fixture)) });
  await expect(ui("attachVideo")).toBeVisible();
  await ui("reviewFile").setInputFiles({ ...original, buffer: Buffer.from("unreadable") });
  await expect(ui("previewCaption")).toContainText("Cannot read");
  await ui("reviewFile").setInputFiles(original);
  await expect(ui("sessionPreview")).toHaveAttribute("data-view", "clip");
  assert.ok(await ui("sessionPreview").evaluate((canvas) => {
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    return pixels.some((r, i) => i % 4 === 0 && r === 255 && pixels[i + 1] === 116 && pixels[i + 2] === 116);
  }), "the recorded candidate is drawn on the original");
  await ui("sessionFrame").press("End");
  await expect(ui("sessionPreview")).toHaveAttribute("data-view", "diagram");
  await expect(ui("attachVideo")).toHaveText("Attach video");
  await ui("source").selectOption("demo");
  await expect(ui("sessionPanel")).toBeVisible();
  await ui("clearSession").click();
  await expect(ui("sessionPanel")).toBeHidden();
  await expect(ui("sessionPreview")).toBeHidden();

  // Unplugging ends the track. A track from an earlier source must not matter.
  const openCamera = async () => {
    await ui("source").selectOption("device");
    await page.waitForFunction(() => document.querySelector("#video").readyState >= 2);
    return page.evaluateHandle(() => document.querySelector("#video").srcObject.getVideoTracks()[0]);
  };
  const end = (track) => track.evaluate((track) => { track.dispatchEvent(new Event("ended")); });
  const stale = await openCamera();
  await ui("source").selectOption("demo");
  const track = await openCamera();
  await end(stale);
  await expect(ui("source")).toHaveValue("device");
  await end(track);
  await expect(ui("source")).toHaveValue("demo");
  await expect(ui("feed")).toHaveText("2D SIMULATION");
  await expect(ui("hint")).toContainText("Camera disconnected");
  await expect(ui("activity")).toContainText("Camera disconnected · simulated feed restored");
  assert.equal(await track.evaluate((track) => track.readyState), "ended");
  await openCamera();
  await expect(ui("source")).toHaveValue("device");
  assert.deepEqual(errors, []);
  console.log("Local metadata, silent video, review, invalid import and deletion passed.");
} finally {
  await browser.close();
}
