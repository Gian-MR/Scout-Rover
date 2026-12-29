import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { frameFit } from "../src/features/camera/video-frame.js";
import { readSession } from "../src/features/session/recorder.js";
import { boxAt, onCar } from "./multi-rover-score.mjs";

// Click each car in IMG_2043 in the running station, play the original clip at
// normal speed through one loop and some seeks, then score the app's own recording.
const directory = process.argv[2];
assert.ok(directory, "Pass the folder containing IMG_2043.MOV");
const truth = JSON.parse(await readFile(new URL("./fixtures/multi-rover.json", import.meta.url)));
const cars = process.argv.length > 3 ? process.argv.slice(3) : Object.keys(truth.cars);
const names = { losi: "Losi", vorza: "HPI Vorza", firestorm: "HPI Firestorm" };
const output = resolve("test-results/multi-rover");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const car of cars) {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1150 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");
    const video = page.locator("#video"), status = page.locator("#carDetectionStatus");
    const seek = (time) => video.evaluate((v, time) => new Promise((done) => {
      v.pause();
      v.onseeked = () => { v.onseeked = null; done(); };
      v.currentTime = time;
    }), time);
    await page.locator("#file").setInputFiles(resolve(directory, `IMG_${truth.clip}.MOV`));
    await page.waitForFunction(() => document.querySelector("#video").readyState >= 2);
    await expect(status).toHaveAttribute("data-state", "searching", { timeout: 90000 });
    if (process.env.MASK) await page.locator("#enableMask").click();
    const start = truth.start[car] + 0.1;
    await seek(start);
    await expect(status).toContainText("click your rover to lock");
    await page.locator("#sessionPanel summary").click();
    await page.locator("#recordOverlays").check();
    await page.locator("#recordSession").click();
    const [bx, by, bw, bh] = boxAt(truth, car, start);
    await page.locator("#screen").scrollIntoViewIfNeeded();
    const bounds = await page.locator("#screen").boundingBox();
    const fit = frameFit(await video.evaluate((v) => ({ width: v.videoWidth, height: v.videoHeight })), bounds.width, bounds.height);
    await page.mouse.click(bounds.x + fit.left + (bx + bw / 2) * fit.width, bounds.y + fit.top + (by + bh / 2) * fit.height);
    await expect(status).toHaveAttribute("data-state", "confirmed");
    // One entire pass, the loop back to the start, then half of the next pass.
    await video.evaluate((v) => new Promise((done, fail) => {
      let loops = 0, last = v.currentTime;
      const timer = setTimeout(() => fail(new Error("Video stalled")), 90000);
      v.requestVideoFrameCallback(function next(_, { mediaTime }) {
        if (mediaTime < last - 1) loops++;
        last = mediaTime;
        if (loops && mediaTime > 10) { clearTimeout(timer); v.pause(); done(); } else v.requestVideoFrameCallback(next);
      });
      void v.play();
    }));
    const seeks = [];
    for (const time of [20, 6, 15, 3]) {
      await seek(time);
      await video.evaluate((v) => v.play());
      await page.waitForTimeout(1200);
      seeks.push([time, await status.getAttribute("data-state"), await page.locator("#profileSummary").textContent()]);
    }
    await page.screenshot({ path: resolve(output, `playback-${car}.png`) });
    await video.evaluate((v) => v.pause());
    await page.locator("#recordSession").click();
    const waiting = page.waitForEvent("download");
    await page.locator("#saveSession").click();
    const { frames } = readSession((await readFile(await (await waiting).path())).toString());
    const recorded = frames.flatMap(({ id, observations }) => observations.filter((o) => o.kind === "tracking").slice(0, 1)
      .map((o) => ({ epoch: id.epoch, t: id.mediaMs / 1000, state: o.state, box: o.overlay?.box ?? null, ageMs: o.completedMs - id.arrivalMs })));
    for (const row of recorded) row.verdict = onCar(truth, car, row.t, row.box);
    // As in multi-rover.mjs, a car needs no lock before enough of it is in view.
    const rows = recorded.filter((row) => row.verdict !== "none" || row.t >= truth.start[car]);
    const count = (verdict) => rows.filter((row) => row.verdict === verdict).length;
    const misses = [];
    for (const { verdict, epoch, t } of rows) {
      const last = misses.at(-1);
      if (verdict === "ok") { if (last) last.open = false; }
      else if (last?.open && last.epoch === epoch) last.end = t;
      else misses.push({ epoch, verdict, start: t, end: t, open: true });
    }
    const ages = rows.map((row) => row.ageMs).sort((a, b) => a - b);
    console.log(`${car}: ${count("ok")}/${rows.length} samples on the car (${(100 * count("ok") / rows.length).toFixed(1)}%), ` +
      `${count("swap")} on another car, ${count("off")} misplaced, ${count("none")} without a lock, ` +
      `median age ${Math.round(ages[ages.length >> 1])} ms, p95 ${Math.round(ages[Math.floor(ages.length * 0.95)])} ms`);
    for (const { epoch, verdict, start, end } of misses) console.log(`  pass ${epoch} ${verdict} ${start.toFixed(2)}–${end.toFixed(2)} s`);
    console.log("  seeks", JSON.stringify(seeks));
    await writeFile(resolve(output, `playback-${car}.json`), JSON.stringify(rows));
    if (count("swap") || count("ok") < 0.97 * rows.length || seeks.some(([, state, profile]) => state !== "confirmed" || !profile.startsWith(names[car]))) process.exitCode = 1;
    assert.deepEqual(errors, []);
    await page.close();
  }
} finally {
  await browser.close();
}
