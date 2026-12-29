import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { overlap, verdict } from "./multi-rover-score.mjs";

// Select each of the three cars in IMG_2043 on its own and follow it through the
// clip, then again with the car hidden, the camera covered or panned away.
// Usage: node multi-rover.mjs <folder with the MOV> [scenario name prefix...]
// FRAMES can point at a folder of numbered JPEGs (one per 1/60 s) for quick runs.
const directory = process.argv[2];
assert.ok(directory, "Pass the folder containing IMG_2043.MOV");
const wanted = process.argv.slice(3);
const truth = JSON.parse(await readFile(process.env.TRUTH || new URL("./fixtures/multi-rover.json", import.meta.url)));
const vision = "/@fs" + fileURLToPath(new URL("../../vision/", import.meta.url));
const output = resolve(process.env.OUTPUT || "test-results/multi-rover");
await mkdir(output, { recursive: true });
const cars = Object.keys(truth.cars);
const end = truth.duration;

// Each scenario lists the times when the selected car cannot be seen.
const scenarios = [
  { name: "clean-60", hz: 60 }, { name: "clean-30", hz: 30 }, { name: "clean-15", hz: 15 }, { name: "clean-8", hz: 8 },
  { name: "cover-0.4", hz: 30, cover: [[4, 4.4], [8, 8.4], [12, 12.4], [16, 16.4], [20, 20.4]] },
  { name: "cover-1", hz: 30, cover: [[3.5, 4.5], [7, 8], [11, 12], [15, 16], [19, 20]] },
  { name: "cover-2.5", hz: 30, cover: [[4, 6.5], [10.5, 13], [17, 19.5]] },
  { name: "cover-6", hz: 30, cover: [[5, 11], [14, 20]] },
  { name: "black-0.5", hz: 30, black: [[4, 4.5], [8, 8.5], [12, 12.5], [16, 16.5], [20, 20.5]] },
  { name: "black-2", hz: 30, black: [[4, 6], [10, 12], [17, 19]] },
  { name: "black-5", hz: 30, black: [[5, 10], [14, 19]] },
  { name: "pan", hz: 30, pan: [[4, 5], [8, 10.5], [15, 18.5]] },
  // Longer pans that leave the car on each side of the view.
  { name: "far-pan", hz: 15, pan: [[4, 7], [9, 13], [15, 21]] },
  { name: "far-pan-flip", hz: 15, pan: [[4, 7], [9, 13], [15, 21]], flip: true },
  { name: "far-pan-left", hz: 15, pan: [[4, 6], [9, 12], [15, 19]], side: -1 },
  { name: "far-pan-right", hz: 15, pan: [[4, 6], [9, 12], [15, 19]], side: 1 },
  // Pans that once moved the lock to a neighbor or lost the car.
  { name: "early-pan", hz: 30, pan: [[3.55, 5.14], [6.9, 10.17], [13.6, 17.65]], flip: true },
  { name: "slow-pan", hz: 8, pan: [[3.03, 6.46], [9.34, 13.77], [16.67, 18.09]], flip: true },
  { name: "twin-pan", hz: 12, pan: [[4.13, 8.24], [9.78, 13.8], [15.82, 18.63]], cover: [[2.11, 2.98], [7.34, 7.9], [11.91, 12.31], [15.83, 16.16], [18.54, 19.59]], flip: true },
  { name: "covered-pan", hz: 30, pan: [[4.89, 7.67], [10.33, 12.37], [15.72, 19.4]], cover: [[2.78, 3.21], [5.87, 6.66], [11.04, 11.99], [15.75, 16.53], [18.74, 19.7]] },
  { name: "close-pan", hz: 30, pan: [[4.43, 6.8], [9.05, 11.2], [12.98, 16.91], [19.51, 22.08]], cover: [[3.1, 4.11], [7.2, 8.08], [10.86, 11.65], [15.98, 16.66]], flip: true, window: 0.55, turn: 0.4 },
  // The selected car never returns. No other car may take its place.
  { name: "gone-3", hz: 15, cover: [[3, 30]] }, { name: "gone-8", hz: 15, cover: [[8, 30]] },
].filter(({ name }) => !wanted.length || wanted.some((prefix) => name.startsWith(prefix)));
assert.ok(scenarios.length, "Unknown scenario");

const browser = await chromium.launch({ channel: "chrome" });
let runs;
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  page.on("console", (message) => { if (message.type() === "error") console.error(message.text()); });
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");
  const input = await page.evaluateHandle(() => Object.assign(document.createElement("input"), { type: "file", multiple: true }));
  const frames = process.env.FRAMES;
  await input.setInputFiles(frames ? (await readdir(frames)).sort().map((name) => resolve(frames, name))
    : [resolve(directory, "IMG_2043.MOV")]);
  runs = await page.evaluate(async ({ vision, input, frames, truth, cars, scenarios, end }) => {
    const { createCarTracking } = await import("/src/features/camera/car-tracking.js");
    const { createRcCarDetector } = await import(vision + "yolo/inference/rc-car-detector.js");
    const { hasUniquePaint, hpiName, losiName, matchRoverPaint, vorzaName } = await import(vision + "rover-tracking/vehicle-profile.js");
    const profiles = [losiName, vorzaName, hpiName].map((name) => ({ name, views: [] }));
    const { samplePaint } = await import("/src/features/camera/profile-panel.js");
    const paint = {
      match: (image, box) => matchRoverPaint(profiles, samplePaint(image, box)),
      isUnique: (index) => hasUniquePaint(profiles, index),
    };
    const detector = createRcCarDetector();
    const inside = (ranges, t) => ranges?.some(([from, to]) => t >= from && t < to);

    function boxAt(car, t) {
      const keys = truth.cars[car];
      const after = keys.findIndex((k) => k[0] >= t - 1e-6);
      const b = keys[after < 0 ? keys.length - 1 : after], a = keys[Math.max(0, (after < 0 ? keys.length : after) - 1)];
      if (!a[1] || !b[1]) return a[1] || b[1] ? (Math.abs(t - a[0]) < Math.abs(t - b[0]) ? a[1] : b[1]) : null;
      const f = b[0] === a[0] ? 0 : Math.max(0, Math.min(1, (t - a[0]) / (b[0] - a[0])));
      return a[1].map((v, i) => v + (b[1][i] - v) * f);
    }

    // Pan a virtual window that normally shows the car until it leaves the view.
    const ease = (v) => v <= 0 ? 0 : v >= 1 ? 1 : v * v * (3 - 2 * v);
    function viewport(scenario, car, t) {
      if (!scenario.pan) return [0, 0, 1, 1];
      const windowSize = scenario.window ?? 0.65, turn = scenario.turn ?? 0.4;
      const [x, y, w, h] = boxAt(car, t);
      const place = (cx, cy) => [cx, cy].map((v) => Math.max(0, Math.min(1 - windowSize, v - windowSize / 2)));
      const home = place(x + w / 2, y + h / 2);
      // Leave toward the other cars, so they stay in view.
      const down = (car === cars[0]) !== Boolean(scenario.flip);
      const away = scenario.side ? [scenario.side < 0 ? x - windowSize - 0.02 : x + w + 0.02, home[1]]
        : [home[0], down ? y + h + 0.02 : y - windowSize - 0.02];
      let f = 0;
      for (const [from, to] of scenario.pan) f = Math.max(f, Math.min(ease((t - from + turn) / turn), ease((to + turn - t) / turn)));
      return [home[0] + (away[0] - home[0]) * f, home[1] + (away[1] - home[1]) * f, windowSize, windowSize];
    }
    function visiblePart([x, y, w, h], [left, top, vw, vh]) {
      const x1 = Math.max(x, left), y1 = Math.max(y, top), x2 = Math.min(x + w, left + vw), y2 = Math.min(y + h, top + vh);
      return { box: [(x1 - left) / vw, (y1 - top) / vh, (x2 - x1) / vw, (y2 - y1) / vh],
        fraction: Math.max(0, x2 - x1) * Math.max(0, y2 - y1) / (w * h) };
    }

    const runs = [];
    for (const scenario of scenarios) for (const car of cars) {
      const canvas = document.createElement("canvas");
      const run = { scenario, car, canvas, now: 0, next: 0, clicked: false, clicks: 0, rows: [] };
      run.tracker = createCarTracking((state) => { if (state === "unavailable") run.failed = true; }, {
        clock: { now: () => run.now }, mask: { clear() {}, canSample: () => false }, redraw() {},
        paint,
        loadDetector: async () => ({
          get backend() { return detector.backend; },
          async detect(...args) { return run.detections = await detector.detect(...args); },
        }),
      });
      runs.push(run);
    }
    await detector.detect(Object.assign(document.createElement("canvas"), { width: 64, height: 64 }));
    if (detector.backend !== "Core ML") throw new Error("Needs the local Core ML detector");

    let video;
    if (!frames) {
      video = document.createElement("video");
      video.muted = true;
      video.src = URL.createObjectURL(input.files[0]);
      await new Promise((done, fail) => { video.onloadeddata = done; video.onerror = fail; });
    }
    for (let index = 0; index / 60 < end; index++) {
      const t = index / 60;
      const due = runs.filter((run) => t >= run.next - 1e-6);
      if (!due.length) continue;
      let drawable;
      if (frames) drawable = await createImageBitmap(input.files[index]);
      else {
        await new Promise((done) => { video.onseeked = done; video.currentTime = t + 0.004; });
        drawable = video;
      }
      const width = frames ? drawable.width : 720;
      const height = frames ? drawable.height : Math.round(720 * video.videoHeight / video.videoWidth);
      const sw = frames ? drawable.width : video.videoWidth, sh = frames ? drawable.height : video.videoHeight;
      for (const run of due) {
        const { scenario, car, canvas, tracker } = run;
        run.next += 1 / scenario.hz;
        const view = viewport(scenario, car, t);
        if (canvas.width !== width) Object.assign(canvas, { width, height });
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#e9dfd6";
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(drawable, view[0] * sw, view[1] * sh, view[2] * sw, view[3] * sh, 0, 0, width, height);
        const target = boxAt(car, t);
        const seen = target && visiblePart(target, view);
        const covered = inside(scenario.cover, t), black = inside(scenario.black, t);
        if (black) {
          ctx.fillStyle = "#0b0b0c";
          ctx.fillRect(0, 0, width, height);
        } else if (covered && target) {
          const [x, y, w, h] = target;
          ctx.fillStyle = "#e9dfd6";
          ctx.fillRect((x - 0.05 * w) * width, (y - 0.05 * h) * height, 1.1 * w * width, 1.1 * h * height);
        }
        run.now = t * 1000;
        run.detections = null;
        const media = { key: t + 1, still: false, drawable: canvas, width, height };
        tracker.expire(run.now);
        await tracker.sample(() => media, run.now);
        const hidden = covered || black || !seen || seen.fraction < 0.35;
        if (!run.clicked && t >= truth.start[car] && !hidden && seen.fraction > 0.6) {
          const [x, y, w, h] = seen.box;
          tracker.select({ x: x + w / 2, y: y + h / 2 }, run.now);
          run.clicked = Boolean(tracker.overlay.observation.box);
          run.clicks++;
        }
        if (!run.clicked) continue;
        const { state, box } = tracker.overlay.observation;
        const others = cars.filter((other) => other !== car).map((other) => boxAt(other, t))
          .filter(Boolean).map((other) => visiblePart(other, view)).filter((other) => other.fraction > 0.2);
        run.rows.push({
          t, state, hidden, fraction: seen?.fraction ?? 0, truth: seen?.box ?? null, others: others.map((o) => o.box),
          box: box && [box.x, box.y, box.width, box.height], confidence: box?.confidence ?? null,
          detections: run.detections?.map((d) => [d.x, d.y, d.width, d.height, d.confidence]) ?? null,
        });
      }
      if (frames) drawable.close();
    }
    return runs.map(({ scenario, car, rows, failed, clicks }) => ({ scenario, car, rows, failed, clicks }));
  }, { vision, input, frames: Boolean(frames), truth, cars, scenarios, end });
} finally {
  await browser.close();
}

const summary = [];
for (const { scenario, car, rows, failed, clicks } of runs) {
  let locked = 0, visible = 0, swapped = 0, phantom = 0, gap = 0, longest = 0, wasHidden = false, returned = null;
  const recoveries = [], ious = [];
  for (const row of rows) {
    const iou = row.box && row.truth ? overlap(row.box, row.truth) : 0;
    row.verdict = verdict(row.box, row.truth, row.others);
    if (row.verdict === "swap") swapped++;
    if (row.hidden) {
      if (row.verdict !== "none") phantom++;
      wasHidden = true;
      returned = null;
      gap = 0;
      continue;
    }
    if (wasHidden) { returned = row.t; wasHidden = false; }
    if (returned !== null && row.verdict === "ok") { recoveries.push(row.t - returned); returned = null; }
    visible++;
    if (row.verdict === "ok") { locked++; ious.push(iou); gap = 0; }
    else if (returned === null) longest = Math.max(longest, ++gap / scenario.hz);
  }
  if (returned !== null) recoveries.push(Infinity);
  summary.push({
    scenario: scenario.name, car, visible, locked: +(100 * locked / Math.max(1, visible)).toFixed(1),
    iou: +(ious.reduce((a, b) => a + b, 0) / Math.max(1, ious.length)).toFixed(2), swapped, phantom,
    longestGap: +longest.toFixed(2), recoveries: recoveries.map((r) => Number.isFinite(r) ? +r.toFixed(2) : "never").join(" "),
    end: rows.at(-1)?.state, ...(failed && { failed }), ...(clicks !== 1 && { clicks }),
  });
}
console.table(summary);
await writeFile(resolve(output, "runs.json"), JSON.stringify({ summary, runs }));
// A missed sample is recoverable. A lock on another car is not.
if (summary.some(({ swapped, failed }) => swapped || failed)) process.exitCode = 1;
