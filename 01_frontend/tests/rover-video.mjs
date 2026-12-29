import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { frameFit } from "../src/features/camera/video-frame.js";
import { photoGallery } from "./profile-gallery.mjs";

// Use the original, locally supplied MOVs so decoding, orientation, timing,
// real inference and the visible overlay are all exercised together.
const directory = process.argv[2];
assert.ok(directory, "Pass the directory containing the original MOV files");
const references = JSON.parse(await readFile(new URL("./fixtures/rover-video.json", import.meta.url)));
const headings = JSON.parse(await readFile(new URL("./fixtures/rover-heading.json", import.meta.url)));
const clips = [
  { id: 1866, x: 0.77, y: 0.65, exits: [[1.12, 1.32], [6.6, 6.83]], returns: [[1.65, 2.4], [7.25, 8.1]] },
  { id: 1862, x: 0.45, y: 0.48, portrait: true, returns: [[10.35, 11.1], [14.9, 15.6]] },
  { id: 1863, x: 0.52, y: 0.52, returns: [[18.25, 19.25]] },
  { id: 1869, x: 0.49, y: 0.46, portrait: true, endViews: [[8, 11.5], [16, 19.25], [30.5, 31.5]] },
].filter(({ id }) => process.argv.length === 3 || process.argv.slice(3).includes(String(id)));
assert.ok(clips.length, "Choose a clip number, e.g. 1869");
const model = process.env.MASK_MODEL || "mobilesam";
assert.ok(["mobilesam", "edgesam"].includes(model), "Set MASK_MODEL to mobilesam or edgesam");
const gallery = process.env.PROFILE_GALLERY;
assert.ok(!gallery || ["known", "withheld"].includes(gallery), "Set PROFILE_GALLERY to known or withheld");
const file = (clip) => resolve(directory, `IMG_${clip.id}.MOV`);
for (const clip of clips) await access(file(clip));

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1150 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  if (gallery) {
    // All four clips show the yellow car. Only independent photographs
    // supply gallery views. The second pass omits the yellow car entirely.
    const { views } = JSON.parse(await readFile("test-results/profiles/views.json"));
    const profiles = photoGallery(views, gallery === "withheld" ? "yellow" : null);
    await page.addInitScript((profiles) => {
      localStorage.setItem("scout-rover.profiles.v1", JSON.stringify(profiles));
    }, profiles);
  }
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");

  // Let the local services compile and load their models before timing playback.
  await page.evaluate(async (model) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 640;
    const body = await new Promise((done) => canvas.toBlob(done, "image/jpeg"));
    for (const path of ["yolo", model === "edgesam" ? "mask-edgesam" : "mask"]) {
      const response = await fetch("/api/vision/" + path, {
        method: "POST", headers: { "X-Rover-Box": "0.13,0.13,0.87,0.87" }, body,
      });
      if (!response.ok) throw new Error(`Core ML ${path} returned ${response.status}`);
      await response.arrayBuffer();
    }
  }, model);

  for (const clip of clips) {
    const video = page.locator("#video");
    const status = page.locator("#carDetectionStatus");
    await video.evaluate((video) => {
      video.onloadedmetadata = () => {
        video.loop = false;
        video.playbackRate = 0.5;
        video.requestVideoFrameCallback(function pauseForClick(_, { mediaTime }) {
          if (mediaTime < 0.5) video.requestVideoFrameCallback(pauseForClick);
          else video.pause();
        });
      };
    });
    await page.locator("#file").setInputFiles(file(clip));
    await page.locator("#maskModel").selectOption(model);
    const enable = page.locator("#enableMask");
    if (await enable.getAttribute("aria-pressed") !== "true") await enable.click();
    await page.waitForFunction(() => {
      const video = document.querySelector("#video");
      return video.paused && video.currentTime > 0.3;
    });
    await expect(status).toContainText("Car detected");
    const frame = await video.evaluate((v) => ({ width: v.videoWidth, height: v.videoHeight }));
    assert.equal(frame.height > frame.width, Boolean(clip.portrait));
    await page.locator("#screen").scrollIntoViewIfNeeded();
    const bounds = await page.locator("#screen").boundingBox();
    const fit = frameFit(frame, bounds.width, bounds.height);
    await page.mouse.click(bounds.x + fit.left + clip.x * fit.width, bounds.y + fit.top + clip.y * fit.height);
    await expect(status).toHaveAttribute("data-state", "confirmed");

    const { samples, probe } = await page.evaluate(async () => {
      const video = document.querySelector("#video");
      const status = document.querySelector("#carDetectionStatus");
      const overlay = document.querySelector("#overlay");
      const profile = document.querySelector("#profileSummary");
      const probe = document.createElement("canvas");
      probe.width = 320;
      probe.height = Math.round(320 * overlay.height / overlay.width);
      const ctx = probe.getContext("2d", { willReadFrequently: true });
      const samples = [];
      function sample(_, { mediaTime: t }) {
        if (!samples.length || t - samples.at(-1).t >= 0.08) {
          ctx.clearRect(0, 0, probe.width, probe.height);
          ctx.drawImage(overlay, 0, 0, probe.width, probe.height);
          const { data } = ctx.getImageData(0, 0, probe.width, probe.height);
          let gold = 0, blue = 0, left = probe.width, right = 0, top = probe.height, bottom = 0;
          for (let i = 0; i < data.length; i += 4) {
            if (Math.abs(data[i] - 139) < 12 && Math.abs(data[i + 1] - 220) < 12 &&
                data[i + 2] > 240 && data[i + 3] > 60) blue++;
            if (data[i] <= 240 || Math.abs(data[i + 1] - 205) >= 12 ||
                Math.abs(data[i + 2] - 107) >= 12 || data[i + 3] <= 60) continue;
            gold++;
            const x = (i / 4) % probe.width, y = Math.floor(i / 4 / probe.width);
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
          samples.push({
            t, state: status.dataset.state, outline: gold > 3, skeleton: blue > 3, profile: profile.textContent,
            x: (left + right + 1) / 2, y: (top + bottom + 1) / 2,
          });
        }
        if (!video.ended) video.requestVideoFrameCallback(sample);
      }
      video.requestVideoFrameCallback(sample);
      video.playbackRate = 1;
      await video.play();
      await new Promise((done, reject) => {
        const timer = setTimeout(() => reject(new Error("Video stalled")), 45000);
        video.onended = () => { clearTimeout(timer); done(); };
      });
      return { samples, probe: { width: probe.width, height: probe.height } };
    });
    const during = ([start, end]) => samples.filter(({ t }) => t >= start && t <= end);
    const outlined = samples.filter(({ outline }) => outline);
    const locked = samples.filter(({ state }) => state === "confirmed");
    const label = `IMG_${clip.id} · ${model}`;
    if (gallery) {
      const named = samples.filter((sample) => sample.profile !== "Generic");
      const wrong = named.filter((sample) => gallery === "withheld" || sample.state !== "confirmed" ||
        sample.profile !== "yellow · automatic");
      console.log(`${label} · ${gallery} · ${named.length} named, ${wrong.length} wrong, ` +
        `${locked.length - named.length} generic out of ${locked.length} locked, ${samples.length} total`);
      assert.equal(wrong.length, 0, label + " assigned the wrong profile");
    }
    // Compare the visible outline with the reviewed locations in video space,
    // accounting for letterboxing. Never count a missing outline as aligned.
    const viewport = frameFit(frame, probe.width, probe.height);
    const targets = references.filter((r) => r.clip === clip.id && r.time > 0.8);
    // The continuous pass has hand-marked axles instead of detector boxes.
    // Center the position tolerance on their midpoint in image pixels.
    if (clip.endViews) {
      for (const { time, front, rear } of headings[clip.id]) {
        if (time <= 0.8) continue;
        const length = Math.hypot((front[0] - rear[0]) * frame.width, (front[1] - rear[1]) * frame.height);
        const w = 1.5 * length / frame.width, h = 1.5 * length / frame.height;
        targets.push({ time, box: [(front[0] + rear[0] - w) / 2, (front[1] + rear[1] - h) / 2, w, h] });
      }
      assert.ok(locked.length >= 0.98 * samples.length, label + " lost a continuously visible car");
      for (const window of clip.endViews) {
        const views = during(window);
        const visible = views.filter((s) => s.state === "confirmed" && s.skeleton);
        console.log(`${label} · ${window.join("–")} s · ${visible.length}/${views.length} with locked skeleton`);
        assert.ok(views.length && visible.length >= 0.85 * views.length, label + " missing end-on skeleton");
      }
    }
    const aligned = targets.filter(({ time, box: [x, y, w, h] }) =>
      outlined.some((s) => Math.abs(time - s.t) < 0.065 &&
        Math.abs((s.x - viewport.left) / viewport.width - x - w / 2) < 0.35 * w &&
        Math.abs((s.y - viewport.top) / viewport.height - y - h / 2) < 0.35 * h));
    console.log(`${label} · ${locked.length}/${samples.length} locked · ${outlined.length} with outline` +
      ` · ${aligned.length}/${targets.length} positions aligned`);
    assert.equal(samples.at(-1).state, "confirmed", label + " should finish locked");
    assert.ok(outlined.length > samples.length * 0.5, label + " missing outlines");
    assert.ok(aligned.length >= targets.length * 0.6, label + " misplaced or missing outlines");
    for (const window of clip.exits ?? []) {
      const absent = during(window);
      assert.ok(absent.length && absent.every((s) => s.state === "recovering" && !s.outline),
        `${label} stale lock or mask at ${window.join("–")} s`);
    }
    for (const window of clip.returns ?? []) {
      assert.ok(during(window).some((s) => s.state === "confirmed" && s.outline),
        `${label} failed to restore the outline at ${window.join("–")} s`);
    }
    await page.locator("#source").selectOption("demo");
    await expect(status).toHaveAttribute("data-state", "waiting");
    await expect(page.locator("#maskStatus")).toBeHidden();
    assert.deepEqual(errors, []);
  }
} finally {
  await browser.close();
}
