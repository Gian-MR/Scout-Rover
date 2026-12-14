import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const directory = process.argv[2];
assert.ok(directory, 'Pass the folder containing the MOVs and the "RC cars" photo directory');
const labels = JSON.parse(await readFile(new URL("./fixtures/rover-heading.json", import.meta.url)));
const crops = JSON.parse(await readFile(new URL("./fixtures/rover-video.json", import.meta.url)));
const vision = "/@fs" + fileURLToPath(new URL("../../vision/", import.meta.url));
const output = resolve("test-results/rover-heading");
await mkdir(output, { recursive: true });

function trackingMetrics(frames, rows, fps) {
  const visible = rows.filter((r) => r.truth != null);
  const axisError = (r) => Math.abs((r.axis - r.truth + 450) % 180 - 90);
  let gap = 0, longestGap = 0;
  for (const frame of frames) {
    gap = frame.state === "confirmed" ? 0 : gap + 1;
    longestGap = Math.max(longestGap, gap);
  }
  return {
    samples: frames.length,
    locked: frames.filter((f) => f.state === "confirmed").length,
    longestGapSeconds: longestGap / fps,
    skeleton: frames.filter((f) => f.state === "confirmed" && f.axis != null).length,
    arrows: frames.filter((f) => f.state === "confirmed" && f.heading != null).length,
    scorable: visible.length,
    aligned: visible.filter((r) => r.axis != null && axisError(r) <= 20).length,
  };
}

// Rear and front are manually marked axle centers in normalized image coordinates.
// Partial views may have an extrapolated center just outside the frame.
function summarize(name, rows, field) {
  const visible = rows.filter((r) => r.truth != null);
  const errors = visible.filter((r) => r[field] != null).map((r) =>
    Math.abs((r[field] - r.truth + 540) % 360 - 180)).sort((a, b) => a - b);
  const correct = errors.filter((e) => e < 90).length;
  const within20 = errors.filter((e) => e <= 20).length;
  const median = errors.length ? (errors[Math.floor(errors.length / 2)] + errors[Math.floor((errors.length - 1) / 2)]) / 2 : null;
  const percent = (n, total) => total ? (n / total * 100).toFixed(1) + "%" : "—";
  const result = {
    name, field, total: visible.length, correct, wrong: errors.length - correct, unknown: visible.length - errors.length,
    accuracy: percent(correct, errors.length), coverage: percent(errors.length, visible.length),
    success: percent(correct, visible.length), within20, median: median?.toFixed(1) ?? "—",
  };
  console.log(Object.values(result).join("\t"));
  return result;
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");
  const input = await page.evaluateHandle(() => Object.assign(document.createElement("input"), { type: "file", multiple: true }));
  const detector = await page.evaluateHandle(async (vision) => {
    const { createRcCarDetector } = await import(vision + "yolo/inference/rc-car-detector.js");
    const detector = createRcCarDetector();
    await detector.detect(document.createElement("canvas"));
    return detector;
  }, vision);
  const backend = await page.evaluate((d) => d.backend, detector);
  assert.equal(backend, "Core ML", "Full-rate replay requires the local Core ML detector");
  console.log(backend, "· group, method, N, correct, wrong, unknown, accuracy, coverage, success, within 20°, median error");
  const groups = process.argv.length > 3 ? process.argv.slice(3) : Object.keys(labels);
  const gallery = [];
  for (const group of groups) {
    const photos = group === "photos";
    const targets = labels[group];
    assert.ok(targets, "Choose " + Object.keys(labels).join(", "));
    const files = photos ? [...new Set(targets.map((row) => row.file))].map((file) => resolve(directory, "RC cars", file))
      : [resolve(directory, `IMG_${group}.MOV`)];
    await input.setInputFiles(files);
    if (photos) assert.equal(files.length, 22);
    const fps = group === "1862" ? 30 : 60;
    const result = await page.evaluate(async ({ detector, vision, input, photos, targets, crops, fps }) => {
      const { createCarTracking } = await import("/src/features/camera/car-tracking.js");
      const { drawRoverTrack } = await import("/src/features/camera/car-overlay.js");
      const { createWheelEstimator } = await import(vision + "rover-tracking/rover-wheels.js");
      const { createWingDetector } = await import(vision + "rover-tracking/rover-heading.js");
      const estimate = createWheelEstimator(), detectWing = createWingDetector();
      const fixed = document.createElement("canvas");
      const rows = [], frames = [], previews = [];
      const times = { skeleton: 0, wing: 0, crops: 0, skeletons: 0 };
      let now = 0, clicked = false, detections;
      const tracker = createCarTracking((state) => {
        if (state === "unavailable") throw new Error("Tracking failed");
      }, {
        clock: { now: () => now }, mask: { clear() {}, canSample: () => false }, redraw() {},
        loadDetector: async () => ({
          get backend() { return detector.backend; },
          async detect(...args) { return detections = await detector.detect(...args); },
        }),
      });
      const center = (target) => ({
        x: (target.front[0] + target.rear[0]) / 2,
        y: (target.front[1] + target.rear[1]) / 2,
      });
      const degrees = (x, y) => Math.atan2(y, x) * 180 / Math.PI;
      function angle(wheels, front, media) {
        if (!wheels || front == null) return null;
        const [a, b, c, d] = wheels;
        const sign = front ? -1 : 1;
        return degrees(sign * (a.x + b.x - c.x - d.x) * media.width, sign * (a.y + b.y - c.y - d.y) * media.height);
      }
      function fixedCrop(media, box) {
        fixed.width = 640;
        fixed.height = Math.round(640 * media.height / media.width);
        fixed.getContext("2d").drawImage(media.drawable, 0, 0, fixed.width, fixed.height);
        let start = performance.now();
        const points = estimate(fixed, box);
        times.skeleton += performance.now() - start;
        times.crops++;
        if (!points) return null;
        start = performance.now();
        const front = detectWing(fixed, box, points);
        times.wing += performance.now() - start;
        times.skeletons++;
        return angle(points, front, media);
      }
      async function sample(media, target) {
        now = media.key * 1000;
        detections = null;
        await tracker.sample(() => media, now, photos);
        if (!detections || detector.backend !== "Core ML") throw new Error("Missed Core ML sample at " + media.key);
        if (!clicked && target?.front) {
          tracker.select(center(target), now, photos);
          clicked = Boolean(tracker.overlay.observation.box);
        }
        const { observation, wheels, heading } = tracker.overlay;
        const box = observation.box;
        const current = {
          time: media.key, state: observation.state, detections: detections.length,
          axis: angle(wheels, 0, media), wing: angle(wheels, heading?.measured, media),
          heading: angle(wheels, heading?.front, media), source: heading?.source ?? "unknown",
        };
        frames.push(current);
        if (!target) return;
        const row = { ...current, ...target };
        if (target.front) {
          const { front, rear } = target;
          row.truth = degrees((front[0] - rear[0]) * media.width, (front[1] - rear[1]) * media.height);
          const { x, y } = center(target);
          if (!box || Math.abs(x - box.x - box.width / 2) > box.width * 0.65 ||
              Math.abs(y - box.y - box.height / 2) > box.height * 0.65) {
            row.reason = detections.length ? "no matching lock" : "no detection";
            row.axis = row.wing = row.heading = null;
          } else if (!wheels) row.reason = "no skeleton";
          else if (row.heading == null) row.reason = "uncertain";
          const crop = crops.find((c) => Math.abs(c.time - media.key) < 0.00001);
          if (crop) {
            const [x, y, width, height] = crop.box;
            row.crop = fixedCrop(media, { x, y, width, height });
          }
        }
        rows.push(row);
        const canvas = document.createElement("canvas");
        canvas.width = 640;
        canvas.height = Math.round(640 * media.height / media.width);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(media.drawable, 0, 0, canvas.width, canvas.height);
        drawRoverTrack(ctx, observation, null, media, canvas.width, canvas.height, wheels, heading);
        previews.push(canvas.toDataURL("image/jpeg", 0.9).split(",")[1]);
      }
      if (photos) {
        for (const file of input.files) {
          const image = new Image();
          image.src = URL.createObjectURL(file);
          await image.decode();
          const drawable = document.createElement("canvas");
          drawable.width = image.width;
          drawable.height = image.height;
          drawable.getContext("2d").drawImage(image, 0, 0);
          for (const target of targets.filter((row) => row.file === file.name)) {
            tracker.reset();
            clicked = false;
            await sample({ key: 0, still: true, drawable, width: image.width, height: image.height }, target);
          }
          URL.revokeObjectURL(image.src);
        }
      } else {
        const video = document.createElement("video");
        video.src = URL.createObjectURL(input.files[0]);
        await new Promise((done, fail) => { video.onloadeddata = done; video.onerror = fail; });
        // Use this detached decoder as a frame source. Drive the real tracker
        // in order at media time, independent of machine and inference speed.
        const schedule = Array.from({ length: Math.ceil(video.duration * fps) }, (_, i) => ({ time: i / fps }));
        for (const target of targets) {
          const key = Math.floor(target.time * fps + 0.0001);
          if (!schedule[key] || schedule[key].target) throw new Error("Invalid or duplicate label at " + target.time);
          schedule[key] = { time: target.time, target };
        }
        for (const { time, target } of schedule) {
          await new Promise((done, fail) => {
            video.onseeked = done;
            video.onerror = fail;
            video.currentTime = time;
          });
          await sample({ key: time, still: false, drawable: video, width: video.videoWidth, height: video.videoHeight }, target);
        }
        URL.revokeObjectURL(video.src);
      }
      return { rows, frames, times, previews };
    }, { input, vision, detector, photos, fps, targets, crops: crops.filter((r) => r.clip === Number(group)) });
    const { rows, frames, times, previews } = result;
    assert.equal(rows.length, targets.length);
    for (const [i, jpeg] of previews.entries()) {
      await writeFile(resolve(output, `${group}-${i}.jpg`), Buffer.from(jpeg, "base64"));
    }
    const summary = photos ? ["yellow", "orange", "truck", "all"].map((car) =>
      summarize(car, rows.filter((r) => car === "all" || r.car === car), "heading")) : [
      summarize(group, rows, "wing"), summarize(group, rows, "heading"),
    ];
    const fixed = rows.filter((r) => "crop" in r);
    if (fixed.length) summary.push(summarize(group, fixed, "crop"));
    const tracking = photos ? null : trackingMetrics(frames, rows, fps);
    if (tracking) console.log(group, "tracking", tracking);
    await writeFile(resolve(output, group + ".json"), JSON.stringify({
      backend, fps: photos ? null : fps, summary, tracking, times, rows, frames,
    }, null, 2));
    gallery.push({ group, rows, summary });
    for (const r of rows.filter((r) => r.truth != null)) {
      const error = r.heading == null ? null : Math.abs((r.heading - r.truth + 540) % 360 - 180);
      if (error == null || error > 20) console.log(r.file ?? r.time, r.car ?? "", r.reason ?? `${error.toFixed(1)}° error`);
    }
    const score = photos ? summary.at(-1) : summary.find((s) => s.field === "heading");
    const answered = score.correct + score.wrong;
    if (group === "1869" && (tracking.locked < tracking.samples * 0.99 ||
        tracking.aligned < tracking.scorable * 0.9 || score.within20 < score.total * 0.9)) {
      console.error(group, "failed the continuous tracking or skeleton regression check");
      process.exitCode = 1;
    }
    if (score.correct < answered * 0.95 || answered < score.total * (photos ? 0.6 : 0.85) ||
        rows.some((r) => r.truth == null && r.heading != null)) {
      console.error(group, "failed the heading regression check");
      process.exitCode = 1;
    }
  }
  const template = await readFile(new URL("./rover-heading-report.html", import.meta.url), "utf8");
  const html = template.replace("/*RESULTS*/[]", () => JSON.stringify(gallery).replaceAll("<", "\\u003c"));
  await writeFile(resolve(output, "index.html"), html);
} finally {
  await browser.close();
}
