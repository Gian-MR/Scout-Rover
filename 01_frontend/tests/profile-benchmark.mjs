// Local-only diagnostic. Query pairs never contribute either photograph to
// their own reference gallery, even when a photo contains more than one car.
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { createProfileMatcher, addReference } from "../../vision/rover-tracking/vehicle-profile.js";
import { photoGallery } from "./profile-gallery.mjs";

const [directory, negatives] = process.argv.slice(2);
assert.ok(directory, 'Pass the folder containing "RC cars"');
const { photos } = JSON.parse(await readFile(new URL("./fixtures/rover-heading.json", import.meta.url)));
const root = "test-results/profiles";
const targets = photos.map((item) => ({ ...item, path: resolve(directory, "RC cars", item.file) }));
if (negatives) {
  for (const label of (await readdir(resolve(negatives, "labels"))).filter((f) => f.endsWith(".txt")).sort()) {
    const rows = await readFile(resolve(negatives, "labels", label), "utf8");
    for (const row of rows.trim().split(/\r?\n/)) {
      const [kind, x, y] = row.split(/\s+/).map(Number);
      if (kind !== 0 || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      targets.push({ center: [x, y], path: resolve(negatives, "images", label.replace(/\.txt$/, ".jpg")) });
    }
  }
}
const vision = "/@fs" + fileURLToPath(new URL("../../vision/", import.meta.url));
await mkdir(root, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
const views = [], outside = [];
try {
  const page = await browser.newPage();
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");
  const input = await page.evaluateHandle(() => Object.assign(document.createElement("input"), { type: "file" }));
  const detector = await page.evaluateHandle(async (path) => (await import(path)).createRcCarDetector(),
    vision + "yolo/inference/rc-car-detector.js");
  for (const [index, target] of targets.entries()) {
    await input.setInputFiles(target.path);
    const { view, png } = await page.evaluate(async ({ vision, input, detector, target }) => {
      const { prepareRoverCrop } = await import("/src/features/camera/rover-mask.js");
      const { describeVehicle } = await import(vision + "rover-tracking/vehicle-profile.js");
      const { createWheelEstimator } = await import(vision + "rover-tracking/rover-wheels.js");
      const image = new Image();
      image.src = URL.createObjectURL(input.files[0]);
      await image.decode();
      URL.revokeObjectURL(image.src);
      const canvas = document.createElement("canvas");
      canvas.width = Math.min(640, image.width);
      canvas.height = Math.round(image.height * canvas.width / image.width);
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      const boxes = await detector.detect(canvas);
      const [x, y] = target.center ?? target.front.map((n, i) => (n + target.rear[i]) / 2);
      const hits = boxes.filter((b) => x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height);
      if (hits.length !== 1) return { view: null };
      const [box] = hits;
      const wheels = createWheelEstimator()(canvas, box);
      const crop = prepareRoverCrop({ drawable: image, width: image.width, height: image.height }, box, wheels);
      const body = await new Promise((done) => crop.input.toBlob(done, "image/jpeg", 0.92));
      const response = await fetch("/api/vision/mask", { method: "POST", headers: crop.headers, body });
      if (!response.ok) throw new Error("Mask backend " + response.status);
      const values = new Float32Array(await response.arrayBuffer());
      canvas.width = canvas.height = 256;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(crop.input, 0, 0, 256, 256);
      const pixels = ctx.getImageData(0, 0, 256, 256);
      const view = describeVehicle(pixels, values, box);
      for (let i = 0; i < values.length; i++) if (!values[i]) pixels.data.fill(128, i * 4, i * 4 + 3);
      ctx.putImageData(pixels, 0, 0);
      return { view, png: canvas.toDataURL().split(",")[1] };
    }, { vision, input, detector, target });
    if (target.center) {
      outside.push({ view, path: target.path });
      continue;
    }
    if (png) await writeFile(`${root}/${index}.png`, Buffer.from(png, "base64"));
    views.push({ car: target.car, photo: photos.findIndex((p) => p.file === target.file), index, view, masked: !!png });
  }
} finally {
  await browser.close();
}

const cars = [...new Set(views.map((v) => v.car))];
const trials = [];
for (const a of views) for (const b of views) {
  if (a.car !== b.car || b.index <= a.index) continue;
  const references = views.filter((v) => ![a.photo, b.photo].includes(v.photo));
  for (const unknown of [false, true]) {
    const gallery = cars.map((name) => {
      let profile = { name, views: [] };
      if (unknown && name === a.car) return profile;
      for (const ref of references.filter((v) => v.car === name && v.view)) {
        try { profile = addReference(profile, ref.view); } catch { /* duplicate angle or full slot */ }
      }
      return profile;
    });
    const matcher = createProfileMatcher();
    matcher.update(gallery, a.view);
    const result = matcher.update(gallery, b.view);
    trials.push({ query: [a.index, b.index], expected: unknown ? null : a.car, selected: cars[result] ?? null });
  }
}
await writeFile(root + "/views.json", JSON.stringify({ views, trials }));
console.log("Usable masked descriptors", views.filter((v) => v.view).length, "/", views.length);
for (const name of [...cars, null]) {
  const tests = trials.filter((t) => t.expected === name);
  const selected = tests.filter((t) => t.selected);
  const wrong = selected.filter((t) => t.selected !== name).length;
  console.log(name ?? "unknown", { pairs: tests.length, matched: selected.length - wrong, wrong, abstained: tests.length - selected.length });
  if (wrong) process.exitCode = 1;
}

// Negative controls use the other dataset's label centers only for selection.
// A wrong preset is counted even if two different unknown cars look alike.
if (negatives) {
  const gallery = photoGallery(views);
  const usable = outside.filter((r) => r.view);
  let pairs = 0, wrong = 0;
  for (const [index, first] of usable.entries()) for (const second of usable.slice(index + 1)) {
    if (first.path === second.path) continue;
    const matcher = createProfileMatcher();
    matcher.update(gallery, first.view);
    if (matcher.update(gallery, second.view) !== null) wrong++;
    pairs++;
  }
  console.log("External controls", { marked: outside.length, usable: usable.length, pairs, wrong });
  assert.ok(pairs > 0, "Choose an external test split with two or more usable unknown cars");
  assert.equal(wrong, 0, "Unknown vehicles must stay generic");
}
