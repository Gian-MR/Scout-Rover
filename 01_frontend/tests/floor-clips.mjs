import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import { frameFit } from "../src/features/camera/video-frame.js";

// Upload each parked recording, mark its first frame and play it in real time.
// Usage: node floor-clips.mjs DIRECTORY [clip prefix, such as 02]
const [directory, only = ""] = process.argv.slice(2);
assert.ok(directory, "Pass the directory containing the parked recordings");
const seeds = JSON.parse(await readFile(new URL("../../vision/mapping/fixtures/parked-grid.json", import.meta.url)));
const working = { width: 405, height: 720 };
// The Losi at the start of each clip, and its median offline position in metres.
const trials = {
  "01_stationary.MOV": { rover: [0.565, 0.445], median: [0.133, -0.126] },
  "02_sideways.MOV": { rover: [0.67, 0.448], median: [0.744, -0.742] },
  "03_orbit.MOV": { rover: [0.688, 0.549], median: [0.233, -1.251] },
  "04_distance.MOV": { rover: [0.611, 0.568], median: [0.382, -1.187] },
};
const quantile = (values, q) => [...values].sort((a, b) => a - b)[Math.round(q * (values.length - 1))];

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const [name, { rover, median }] of Object.entries(trials)) {
    if (!name.startsWith(only)) continue;
    const page = await browser.newPage({ viewport: { width: 1600, height: 1150 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");
    const panel = page.locator("#floorPanel"), status = page.locator("#carDetectionStatus");
    await page.locator("#file").setInputFiles(join(directory, name));
    await expect(page.locator("#videoTimeline")).toBeEnabled({ timeout: 20000 });
    // Drag the timeline back to the frame used for the fixture's corners.
    await page.locator("#videoTimeline").evaluate((input) => {
      input.value = "0";
      input.dispatchEvent(new Event("input"));
    });
    await expect(status).toHaveAttribute("data-state", "searching", { timeout: 60000 });

    const picker = page.locator("#floorCorners");
    await page.locator("#floorSetup").click();
    const { corners } = seeds.clips[name];
    // The close-up cuts off every tile, so one corner lies outside the image.
    const margin = corners.some(([x, y]) => x > working.width || y > working.height) ? 0.6 : 0;
    if (margin) await page.locator("#floorOutside").click();
    for (const [x, y] of corners) {
      const area = await picker.boundingBox();
      const place = (value, size, length) => (value / size + margin) / (1 + 2 * margin) * length;
      await picker.click({ position: { x: place(x, working.width, area.width), y: place(y, working.height, area.height) } });
    }
    await expect(page.locator("#floorStart")).toBeEnabled();
    await page.screenshot({ path: `test-results/floor-dialog-${name.slice(0, 2)}.png` });
    await page.locator("#floorStart").click();
    await expect(panel).toHaveAttribute("data-state", "tracking", { timeout: 30000 });
    const bounds = await page.locator("#screen").boundingBox();
    const fit = frameFit(working, bounds.width, bounds.height);
    await page.locator("#togglePlayback").click();
    // The Losi may only be detected once playback starts.
    await expect(status).toContainText("Car detected", { timeout: 5000 });
    await page.locator("#screen").click({
      position: { x: fit.left + rover[0] * fit.width, y: fit.top + rover[1] * fit.height },
    });
    await expect(status).toHaveAttribute("data-state", "confirmed");

    const samples = await page.evaluate(async () => {
      const video = document.querySelector("#video"), samples = [];
      while (video.currentTime < video.duration - 0.4) {
        await new Promise((done) => setTimeout(done, 100));
        samples.push({
          time: video.currentTime, state: document.querySelector("#floorPanel").dataset.state,
          position: document.querySelector("#floorPosition").textContent,
          status: document.querySelector("#floorStatus").textContent,
          rover: document.querySelector("#carDetectionStatus").dataset.state,
        });
        if (samples.length > 900) throw new Error("Playback stalled");
      }
      return samples;
    });
    await page.screenshot({ path: `test-results/floor-${name.slice(0, 2)}.png`, fullPage: true });
    const lost = samples.find((s) => s.state !== "tracking");
    const positions = samples.filter((s) => /\d/.test(s.position))
      .map((s) => s.position.replace(" m", "").split(" / ").map(Number));
    const errorsCm = positions.map(([x, y]) => 100 * Math.hypot(x - median[0], y - median[1]));
    console.log(name, `floor ${samples.filter((s) => s.state === "tracking").length}/${samples.length}`,
      `position ${positions.length}/${samples.length}`,
      `from offline median: median ${quantile(errorsCm, 0.5).toFixed(1)} cm, p95 ${quantile(errorsCm, 0.95).toFixed(1)} cm, max ${Math.max(...errorsCm).toFixed(1)} cm`,
      lost ? `first loss ${lost.time.toFixed(1)} s: ${lost.status}` : "");
    const missing = {};
    for (const s of samples) if (!/\d/.test(s.position)) {
      const key = `${s.rover}: ${s.status}`;
      missing[key] = (missing[key] ?? 0) + 1;
    }
    console.log("  without a position:", missing);
    assert.equal(lost, undefined);
    assert.ok(positions.length > 0.7 * samples.length);
    assert.ok(quantile(errorsCm, 0.95) < 8);

    // The looping clip shows the marked frame again, so tracking restarts there.
    await page.waitForFunction(() => document.querySelector("#video").currentTime < 5);
    await expect(panel).toHaveAttribute("data-state", "tracking", { timeout: 5000 });
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
}
