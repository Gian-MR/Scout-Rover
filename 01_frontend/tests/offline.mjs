import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";

const station = new URL(process.env.STATION_URL || "http://127.0.0.1:5173");
const browser = await chromium.launch({
  channel: "chrome", args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});
try {
  for (const mode of ["missing", "browser", "native"]) {
    if (mode === "native" && (process.platform !== "darwin" || process.arch !== "arm64")) continue;
    const context = await browser.newContext({ permissions: ["camera"], serviceWorkers: "block" });
    const outside = [], page = await context.newPage();
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== station.origin) {
        outside.push(url.origin);
        return route.abort();
      }
      if (mode !== "native" && url.pathname.startsWith("/api/vision/")) return route.fulfill({ status: 503 });
      if (mode === "missing" && url.pathname.includes("depth") && url.pathname.endsWith(".onnx")) {
        return route.fulfill({ status: 404 });
      }
      return route.continue();
    });
    await page.goto(station.href);
    await page.locator("#source").selectOption("device");
    await page.locator("#liveDepth").click();
    const status = page.locator("#depthStatus");
    if (mode === "missing") {
      await expect(status).toContainText("Depth unavailable", { timeout: 20000 });
    } else {
      await expect(page.locator("#depthComparison")).toHaveAttribute("data-backend",
        mode === "native" ? "coreml" : "wasm", { timeout: 120000 });
    }
    await expect(page.locator("#carDetectionStatus")).toContainText(mode === "native" ? "Core ML" : "browser CPU",
      { timeout: 120000 });
    assert.deepEqual(outside, [], "station tried to reach an external host");
    console.log(mode, await status.textContent(), "· no external requests");
    await context.close();
  }
} finally {
  await browser.close();
}
