import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const detection = new Float32Array(300 * 6);
  detection.set([128, 224, 512, 416, 0.9, 0]);
  await page.route("**/api/vision/yolo", (route) => route.fulfill({
    body: Buffer.from(detection.buffer), contentType: "application/octet-stream",
  }));
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");

  // Use different frame sizes so we can check the browser actually switched decoders.
  async function clip(name, width) {
    const bytes = await page.evaluate(async (width) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = 120;
      const ctx = canvas.getContext("2d");
      const stream = canvas.captureStream(15);
      const recorder = new MediaRecorder(stream, { mimeType: "video/webm" });
      const data = new Promise((resolve) => { recorder.ondataavailable = (e) => resolve(e.data); });
      recorder.start();
      for (const color of Array(4).fill(["red", "blue", "green"]).flat()) {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, width, 120);
        ctx.fillStyle = "gold";
        ctx.fillRect(width * 0.2, 10, width * 0.6, 100);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      recorder.stop();
      stream.getTracks().forEach((track) => track.stop());
      return Array.from(new Uint8Array(await (await data).arrayBuffer()));
    }, width);
    return { name, mimeType: "video/webm", buffer: Buffer.from(bytes) };
  }

  const first = await clip("first.webm", 160);
  const second = await clip("second.webm", 240);
  const broken = { name: "broken.webm", mimeType: "video/webm", buffer: Buffer.from("bad") };
  const source = page.locator("#source");
  const list = page.locator("#videoList");
  const previous = page.locator("#previousVideo");
  const next = page.locator("#nextVideo");
  const open = page.locator("#openVideos");
  const playing = (width) => page.waitForFunction((width) => {
    const v = document.querySelector("#video");
    return v.videoWidth === width && v.readyState >= 2 && !v.paused && v.loop;
  }, width, { timeout: 5000 });

  const choose = page.waitForEvent("filechooser");
  await source.selectOption("clip");
  const picker = await choose;
  assert.ok(picker.isMultiple());
  await picker.setFiles([first, second, broken]);
  await playing(160);
  await expect(previous).toBeDisabled();
  await expect(list).toHaveValue("0");
  const timeline = page.locator("#videoTimeline");
  const tracker = page.locator("#carDetectionStatus");
  const settled = () => page.waitForFunction(() => !document.querySelector("#video").seeking);
  await expect(timeline).toBeEnabled();
  await page.getByRole("button", { name: "Pause video" }).click();
  const play = page.getByRole("button", { name: "Play video" });
  await expect(play).toBeVisible();
  await timeline.fill("0.10");
  await settled();
  await expect(tracker).toContainText("Car detected");
  await page.locator("#screen").click();
  await expect(tracker).toHaveAttribute("data-state", "confirmed");
  // This synthetic detection is a plain rectangle with no wheel landmarks.
  const orange = page.locator('#trackingGaps button[data-kind="skeleton"]');
  await expect(orange).toHaveCount(1);
  await expect(orange).toHaveAccessibleName(/Skeleton/);
  assert.equal(await orange.evaluate((el) => getComputedStyle(el, "::before").backgroundColor), "rgb(255, 159, 53)");
  await orange.click();
  await settled();
  await expect(tracker).toHaveAttribute("data-state", "confirmed");
  await page.locator("#removeGap").click();
  await expect(orange).toHaveCount(0);
  await page.locator("#enableSkeleton").click();
  // Wait longer than the tracker recovery timeout while the picture is frozen.
  await page.waitForTimeout(1400);
  await expect(tracker).toHaveAttribute("data-state", "confirmed");
  await expect(page.locator("#videoTime")).toContainText("0:00.10 /");
  await timeline.press("ArrowLeft");
  await settled();
  await expect(page.locator("#videoTime")).toContainText("0:00.09 /");
  await expect(tracker).toHaveAttribute("data-state", "confirmed");
  await timeline.press("ArrowRight");
  await settled();
  await expect(page.locator("#videoTime")).toContainText("0:00.10 /");
  await expect(tracker).toHaveAttribute("data-state", "confirmed");
  await play.click();
  await playing(160);
  const bar = await timeline.boundingBox();
  await page.mouse.move(bar.x + bar.width * 0.8, bar.y + bar.height / 2);
  await page.mouse.down();
  await page.mouse.move(bar.x + bar.width * 0.25, bar.y + bar.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect(play).toBeVisible();
  await settled();
  const fraction = await page.locator("#video").evaluate((v) => v.currentTime / v.duration);
  assert.ok(Math.abs(fraction - 0.25) < 0.05);
  await expect(tracker).toHaveAttribute("data-state", "confirmed");
  await page.locator("#screen").click();
  await expect(tracker).toHaveAttribute("data-state", "searching");
  await timeline.fill("0.12");
  await settled();
  await expect(tracker).toContainText("Car detected");
  await page.locator("#screen").click();
  await expect(tracker).toHaveAttribute("data-state", "confirmed");
  const gaps = page.locator("#trackingGaps button");
  const gapList = page.locator("#gapList");
  await expect(gaps).toHaveCount(0);
  // Drop detections during playback, then restore them before the clip loops.
  detection[4] = 0;
  await play.click();
  await expect(gaps).toHaveCount(1);
  await expect(gaps).toHaveAttribute("data-kind", "rover");
  detection[4] = 0.9;
  await expect(tracker).toHaveAttribute("data-state", "confirmed");
  await gaps.first().click();
  await settled();
  await expect(play).toBeVisible();
  await expect(page.locator("#removeGap")).toBeEnabled();
  const lossTime = await page.locator("#video").evaluate((v) => v.currentTime);
  assert.ok(lossTime >= 0.12);
  await timeline.fill("0.01");
  await settled();
  await expect(page.locator("#removeGap")).toBeDisabled();
  await gapList.selectOption("0");
  await settled();
  await expect(page.locator("#video")).toHaveJSProperty("currentTime", lossTime);
  await next.click();
  await playing(240);
  await expect(gaps).toHaveCount(0);
  await expect(page.locator("#carDetectionStatus")).toHaveAttribute("data-state", "searching");
  await expect(list.locator("option:checked")).toHaveText("2 of 3 · second.webm");
  await next.click();
  await expect(page.locator("#videoStatus")).toBeVisible();
  await expect(timeline).toBeDisabled();
  await expect(next).toBeDisabled();
  await previous.click();
  await playing(240);
  await expect(page.locator("#videoStatus")).toBeHidden();
  await list.selectOption("0");
  await playing(160);
  await expect(gaps).toHaveCount(1);
  await gapList.selectOption("0");
  await settled();
  await page.locator("#removeGap").click();
  await expect(gaps).toHaveCount(0);
  await expect(page.locator("#gapControls")).toBeHidden();
  await play.click();

  await page.setViewportSize({ width: 390, height: 844 });
  const reopen = async (files) => {
    const chooser = page.waitForEvent("filechooser");
    await open.click();
    await (await chooser).setFiles(files);
  };
  await reopen([]);
  await expect(list.locator("option")).toHaveCount(3);
  await playing(160);
  await reopen([{ ...second, name: "long-name-".repeat(15) + ".webm" }]);
  await playing(240);
  await expect(list.locator("option")).toHaveCount(1);
  await expect(gaps).toHaveCount(0);
  await expect(previous).toBeDisabled();
  await expect(next).toBeDisabled();
  assert.ok(await page.locator("#videoToolbar").evaluate((el) => el.scrollWidth <= el.clientWidth));
  await reopen([first, second]);
  await playing(160);
  await page.locator("#expand").click();
  await expect(page.locator(".viewer")).toHaveClass(/is-expanded/);
  await next.click();
  await playing(240);
  await page.locator("#expand").click();
  await expect(page.locator(".viewer")).not.toHaveClass(/is-expanded/);
  // Finish one depth request after a seek. It must never appear at the destination.
  await page.getByRole("button", { name: "Pause video" }).click();
  await timeline.fill("0.1");
  await settled();
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  const secondRequest = Promise.withResolvers(), finish = Promise.withResolvers();
  const third = Promise.withResolvers();
  let count = 0;
  await page.route("**/api/vision/depth", async (route) => {
    if (++count === 1) {
      started.resolve();
      await resume.promise;
    } else if (count === 2) {
      secondRequest.resolve();
      await finish.promise;
    } else await third.promise;
    await route.fulfill({ body: Buffer.from(new Float32Array([0, 1]).buffer),
      headers: { "X-Depth-Width": "2", "X-Depth-Height": "1" } });
  });
  await page.locator("#liveDepth").click();
  await started.promise;
  await timeline.fill("0.8");
  await settled();
  resume.resolve();
  await secondRequest.promise;
  assert.equal(await page.locator("#depthComparison").isHidden(), true, "pre-seek depth was displayed");
  finish.resolve();
  await expect(page.locator("#depthComparison")).toBeVisible();
  await timeline.fill("0.1");
  await settled();
  await expect(page.locator("#depthComparison")).toBeHidden();
  third.resolve();
  await source.selectOption("images");
  await expect(page.locator("#videoToolbar")).toBeHidden();
  await expect(list.locator("option")).toHaveCount(0);
  await expect(page.locator("#imageToolbar")).toBeVisible();

  await source.selectOption("demo");
  const viewer = page.locator(".viewer");
  const expanded = /is-expanded/;
  await page.evaluate(() => { Element.prototype.nativeFullscreen = Element.prototype.requestFullscreen;
    Element.prototype.requestFullscreen = () => Promise.reject(new Error("unavailable")); });
  await page.locator("#expand").click();
  await expect(viewer).toHaveClass(expanded);
  await page.locator("#block").click();
  await page.locator("#screen").press("Enter");
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveClass(expanded);
  await page.keyboard.press("Escape");
  await expect(viewer).not.toHaveClass(expanded);

  await page.evaluate(() => { Element.prototype.requestFullscreen = Element.prototype.nativeFullscreen; });
  await page.keyboard.press("f");
  await expect(viewer).toHaveClass(expanded);
  await page.keyboard.press("f");
  await expect(viewer).not.toHaveClass(expanded);
  const openPage = async (hash, id) => {
    await page.evaluate((hash) => { location.hash = hash; }, hash);
    await expect(page.locator(id)).toBeVisible();
  };
  await page.keyboard.press("f");
  await expect(viewer).toHaveClass(expanded);
  await openPage("#controller", "#controller");
  await page.keyboard.press("f");
  await expect(viewer).not.toHaveClass(expanded);
  await page.keyboard.press("f");
  await page.waitForTimeout(300);
  await expect(viewer).not.toHaveClass(expanded);
  await openPage("#overview", "#workspace");
  // The hash changes before the hashchange event hides the viewer.
  await page.evaluate(() => {
    location.hash = "#controller";
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "f" }));
  });
  await page.waitForTimeout(300);
  await expect(viewer).not.toHaveClass(expanded);
  await openPage("#overview", "#workspace");
  await page.keyboard.press("f");
  await expect(viewer).toHaveClass(expanded);
  await page.keyboard.press("f");
  await expect(viewer).not.toHaveClass(expanded);
  assert.deepEqual(errors, []);
  console.log("Video selection, playback, switching, error recovery and mobile layout passed.");
} finally {
  await browser.close();
}
