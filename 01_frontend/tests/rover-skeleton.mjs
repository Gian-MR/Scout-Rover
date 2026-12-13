import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

// Approximate chassis directions read from the original videos, in degrees
// clockwise from horizontal. Front and rear are interchangeable for this test.
// Match the nearest annotated detector crop so the wheel estimator runs afresh.
const directions = {
  1862: [[0.42, 80], [0.83, 75], [3, 30], [5, 35], [5.67, 45], [8.08, 100],
    [9.33, 155], [9.58, 155], [9.92, 0], [12.92, 50]],
  1863: [[1, 50], [1.5, 45], [2.25, 40], [5.08, 65], [6.83, 130], [8.33, 20],
    [11.92, 115], [13, 120], [18.42, 95], [19.08, 95]],
  1866: [[0.4, 85], [0.6, 80], [0.8, 80], [1.8, 75], [2.2, 90], [2.6, 80],
    [4.8, 60], [7.17, 85], [8.2, 85], [8.6, 85]],
};
const directory = process.argv[2];
assert.ok(directory, "Pass the folder containing the three original MOVs");
const labels = JSON.parse(await readFile(new URL("./fixtures/rover-video.json", import.meta.url)));
const modulePath = "/@fs" + fileURLToPath(new URL("../../vision/rover-tracking/rover-wheels.js", import.meta.url));
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");
  const file = await page.evaluateHandle(() => Object.assign(document.createElement("input"), { type: "file" }));
  for (const [id, angles] of Object.entries(directions)) {
    await file.setInputFiles(resolve(directory, `IMG_${id}.MOV`));
    const rows = angles.map(([t, angle]) => {
      const row = labels.find(({ clip, time }) => clip === Number(id) && Math.abs(t - time) < 0.005);
      assert.ok(row, `Missing detector crop for ${id} at ${t}s`);
      return { time: row.time, box: row.box, angle };
    });
    const errors = await page.evaluate(async ({ file, rows, modulePath }) => {
      const estimate = (await import(modulePath)).createWheelEstimator();
      const video = document.createElement("video");
      video.src = URL.createObjectURL(file.files[0]);
      await new Promise((done, fail) => { video.onloadeddata = done; video.onerror = fail; });
      const frame = document.createElement("canvas");
      frame.width = 640;
      frame.height = Math.round(frame.width * video.videoHeight / video.videoWidth);
      const errors = [];
      for (const { time, box: [x, y, width, height], angle } of rows) {
        await new Promise((done, fail) => {
          video.onseeked = done;
          video.onerror = fail;
          video.currentTime = time;
        });
        frame.getContext("2d").drawImage(video, 0, 0, frame.width, frame.height);
        const wheels = estimate(frame, { x, y, width, height });
        if (!wheels) {
          errors.push({ time, missing: true });
          continue;
        }
        const [a, b, c, d] = wheels;
        const dx = (a.x + b.x - c.x - d.x) * frame.width;
        const dy = (a.y + b.y - c.y - d.y) * frame.height;
        const measured = (Math.atan2(dy, dx) * 180 / Math.PI + 180) % 180;
        const difference = Math.abs(measured - angle);
        if (Math.min(difference, 180 - difference) > 20) errors.push({ time, measured, angle });
      }
      URL.revokeObjectURL(video.src);
      return errors;
    }, { file, rows, modulePath });
    console.log(`IMG_${id} · ${rows.length - errors.length}/${rows.length} aligned`, errors);
    assert.ok(errors.length <= 1, `Unexpected chassis orientation or missing wheels on IMG_${id}`);
  }
} finally {
  await browser.close();
}
