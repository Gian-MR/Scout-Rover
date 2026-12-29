import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { frameFit } from "../src/features/camera/video-frame.js";

// Feed a local recording through the device camera path. The camera keeps
// delivering its first frame until the floor has been calibrated by hand.
const directory = process.argv[2];
assert.ok(directory, "Pass the directory containing 02_sideways.MOV");
const name = "02_sideways.MOV";
const clip = resolve(directory, name);
await access(clip);
const seed = JSON.parse(await readFile(new URL("../../vision/mapping/fixtures/parked-grid.json", import.meta.url)));
const working = { width: 405, height: 720 };
const { corners } = seed.clips[name];
const rover = { x: 0.67, y: 0.448 };
const seconds = 8;
// Optionally let the camera move while the operator marks the frozen frame.
const moving = process.argv.includes("--moving");

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1150 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");

  const panel = page.locator("#floorPanel");
  const position = page.locator("#floorPosition");
  const status = page.locator("#carDetectionStatus");
  const idle = { state: await panel.getAttribute("data-state", { timeout: 5000 }), position: await position.textContent() };
  assert.ok(idle.state && idle.state !== "tracking", "The floor panel needs an idle data-state");
  assert.doesNotMatch(idle.position, /\d/);

  // A file input reads the large MOV from disk without copying it over CDP.
  await page.evaluate(() => {
    const input = document.createElement("input");
    input.type = "file";
    input.id = "testCameraFile";
    input.hidden = true;
    document.body.append(input);
  });
  await page.locator("#testCameraFile").setInputFiles(clip);
  const size = await page.evaluate(async () => {
    const recording = document.createElement("video");
    recording.muted = true;
    recording.playsInline = true;
    recording.preload = "auto";
    recording.src = URL.createObjectURL(document.querySelector("#testCameraFile").files[0]);
    await new Promise((done, reject) => {
      recording.onloadeddata = done;
      recording.onerror = () => reject(new Error("Chrome cannot decode the recording: " + recording.error?.message));
    });
    const canvas = document.createElement("canvas");
    canvas.width = recording.videoWidth / 2;
    canvas.height = recording.videoHeight / 2;
    const ctx = canvas.getContext("2d");
    const draw = () => ctx.drawImage(recording, 0, 0, canvas.width, canvas.height);
    draw();
    // Redraw while held too, as a still camera continues to send frames.
    setInterval(draw, 1000 / 30);
    const camera = { recording, streams: [] };
    navigator.mediaDevices.getUserMedia = async () => {
      const stream = canvas.captureStream(30);
      camera.streams.push(stream);
      return stream;
    };
    window.testCamera = camera;
    return { width: canvas.width, height: canvas.height };
  });
  assert.equal(size.width / size.height, working.width / working.height, "The recording must be upright 9:16");

  await page.locator("#source").selectOption("device");
  await page.waitForFunction(({ width, height }) => {
    const video = document.querySelector("#video");
    return video.readyState >= 2 && video.videoWidth === width && video.videoHeight === height;
  }, size);

  // Select the Losi used for the parked trial. Other cars are parked behind it.
  await expect(status).toContainText("Car detected", { timeout: 120000 });
  const bounds = await page.locator("#screen").boundingBox();
  const fit = frameFit(size, bounds.width, bounds.height);
  await page.locator("#screen").click({
    position: { x: fit.left + rover.x * fit.width, y: fit.top + rover.y * fit.height },
  });
  await expect(status).toHaveAttribute("data-state", "confirmed", { timeout: 15000 });

  await page.locator("#floorSetup").click();
  const picker = page.locator("#floorCorners");
  await expect(picker).toBeVisible();
  if (moving) {
    await page.evaluate(() => window.testCamera.recording.play());
    await page.waitForTimeout(4000);
  }
  for (const [x, y] of corners) {
    // Measure every time because selecting a point can change the layout.
    const area = await picker.boundingBox();
    const image = frameFit(working, area.width, area.height);
    await picker.click({ position: {
      x: image.left + x / working.width * image.width,
      y: image.top + y / working.height * image.height,
    } });
  }
  if (!moving) assert.equal(await page.evaluate(() => window.testCamera.recording.currentTime), 0, "Calibration uses the first frame");
  await page.locator("#floorStart").click();
  // The first request can include the Python worker's startup.
  await expect(panel).toHaveAttribute("data-state", "tracking", { timeout: 30000 });

  const samples = await page.evaluate(async (seconds) => {
    const { recording } = window.testCamera;
    const panel = document.querySelector("#floorPanel");
    const position = document.querySelector("#floorPosition");
    const samples = [];
    seconds += recording.currentTime;
    await recording.play();
    const deadline = performance.now() + seconds * 4000;
    while (recording.currentTime < seconds) {
      if (performance.now() > deadline) throw new Error("The simulated camera stalled");
      await new Promise((done) => setTimeout(done, 100));
      samples.push({ time: recording.currentTime, state: panel.dataset.state, position: position.textContent });
    }
    return samples;
  }, seconds);
  const tracked = samples.filter((sample) => sample.state === "tracking" && /\d/.test(sample.position));
  console.log(`Floor tracked with a position in ${tracked.length}/${samples.length} samples over ${seconds} s`);
  // Check while the camera is still moving, allowing a briefly missed frame.
  await expect(panel).toHaveAttribute("data-state", "tracking");
  await expect(position).toHaveText(/\d/);
  assert.equal(await page.evaluate(() => window.testCamera.recording.ended), false);
  console.log("Position:", (await position.textContent()).trim());

  await page.locator("#source").selectOption("demo");
  await expect(panel).toHaveAttribute("data-state", idle.state);
  await expect(position).toHaveText(idle.position);
  assert.equal(await page.evaluate(() => window.testCamera.streams[0].getTracks()[0].readyState), "ended");

  // A calibration belongs to one camera session and must not come back.
  await page.locator("#source").selectOption("device");
  await page.waitForFunction(() => window.testCamera.streams.length === 2 &&
    document.querySelector("#video").currentTime > 1);
  assert.notEqual(await panel.getAttribute("data-state"), "tracking");
  assert.doesNotMatch(await position.textContent(), /\d/);
  assert.deepEqual(errors, []);
  console.log("Changing the source cleared the floor calibration and position");
} finally {
  await browser.close();
}
