// Exercise the actual local runners on a repeatable camera stream. A still
// translated by a few pixels is a load fixture, not a localization benchmark.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { readSession, sessionReport } from "../src/features/session/recorder.js";

const [photo, seconds = "30", mask = "mobilesam"] = process.argv.slice(2);
assert.ok(photo && Number(seconds) > 0 && Number(seconds) <= 1800,
  "Pass a local JPEG with a centered car and duration in seconds (1–1800)");
const jpeg = (await readFile(photo)).toString("base64");
const browser = await chromium.launch({ channel: "chrome" });
try {
  const station = new URL(process.env.STATION_URL || "http://127.0.0.1:5173");
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === station.origin) return route.continue();
    errors.push("External request blocked");
    return route.abort();
  });
  await page.addInitScript((jpeg) => {
    navigator.mediaDevices.getUserMedia = async () => {
      const image = new Image();
      image.src = "data:image/jpeg;base64," + jpeg;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const ctx = canvas.getContext("2d");
      const stream = canvas.captureStream(30);
      const timer = setInterval(() => {
        if (!stream.active) return clearInterval(timer);
        ctx.drawImage(image, Math.round(3 * Math.sin(performance.now() / 600)) - 3, 0, canvas.width + 6, canvas.height);
      }, 1000 / 30);
      return stream;
    };
  }, jpeg);
  const item = (id) => page.locator("#" + id);
  await page.goto(station.href);
  await item("source").selectOption("device");
  await expect(item("carDetectionStatus")).toContainText("Car detected", { timeout: 90000 });
  await item("maskModel").selectOption(mask);
  await item("enableMask").click();
  await item("screen").click();
  await expect(item("carDetectionStatus")).toHaveAttribute("data-state", "confirmed");
  await expect(item("maskStatus")).toHaveText(/· Core ML$/, { timeout: 90000 });
  await item("liveDepth").click();
  await expect(item("depthComparison")).toHaveAttribute("data-backend", "coreml", { timeout: 90000 });
  await item("sessionPanel").locator("summary").click();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  await item("recordSession").click();
  const samples = [];
  const start = Date.now();
  while (true) {
    const elapsed = Date.now() - start;
    const { metrics } = await cdp.send("Performance.getMetrics");
    const heapMiB = metrics.find((m) => m.name === "JSHeapUsedSize").value / 1048576;
    samples.push({ elapsed, heapMiB });
    console.log(Math.round(elapsed / 1000) + "s", Math.round(heapMiB) + " MiB JS heap", await item("sessionCount").textContent());
    if (elapsed >= Number(seconds) * 1000 || await item("recordSession").isHidden()) break;
    await page.waitForTimeout(Math.min(30000, Number(seconds) * 1000 - elapsed));
  }
  if (await item("recordSession").isVisible()) await item("recordSession").click();
  const waiting = page.waitForEvent("download");
  await item("saveSession").click();
  const saved = readSession(await readFile(await (await waiting).path(), "utf8"));
  const report = sessionReport(saved);
  const tracking = saved.frames.flatMap((row) => row.observations.filter((o) => o.kind === "tracking"));
  const confirmed = tracking.filter((o) => o.state === "confirmed").length;
  const summary = { ...report, maskModel: mask, confirmed, samples, errors };
  await mkdir("test-results", { recursive: true });
  await writeFile("test-results/vision-soak-" + mask + ".json", JSON.stringify(summary, null, 2));
  console.log({ ...report, confirmed });
  assert.deepEqual(errors, []);
  assert.equal(saved.reason, "operator");
  assert.ok(confirmed && report.mask.count && report.depth.count);
} finally {
  await browser.close();
}
