import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
const browser = await chromium.launch({ channel: "chrome", headless: true });
await mkdir("screenshots", { recursive: true });
try {
  for (const [name, width, height] of [
    ["desktop", 1440, 1000],
    ["mobile", 390, 844],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: name === "mobile",
      hasTouch: name === "mobile",
      deviceScaleFactor: 1,
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(process.env.STATION_URL || "http://127.0.0.1:5178");
    await page.locator(".vehicle").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const [label, id] of [
      ["Camera", "workspace"],
      ["Activity", "activity"],
      ["Overview", "overview"],
    ]) {
      await page.getByRole("link", { name: label, exact: true }).click();
      assert.equal(new URL(page.url()).hash, "#" + id);
    }
    const rover = page.getByRole("button", {
      name: "Toggle simulated Losi 8IGHT-T 2.0 connection",
    });
    await rover.click();
    assert.equal(await page.locator("#rover-0").textContent(), "—");
    await rover.click();
    const screen = page.locator("#screen");
    await screen.scrollIntoViewIfNeeded();
    if (name === "mobile") await screen.tap({ position: { x: 180, y: 100 } });
    else await screen.click({ position: { x: 180, y: 100 } });
    await page.locator("#block").click();
    await screen.click({ position: { x: 35, y: 45 } });
    await page.locator("#run").click();
    await page.locator("#state").filter({ hasText: "Arrived" }).waitFor();
    await page.locator("#clear").click();
    assert.equal(await page.locator("#state").textContent(), "Standby");
    await page.locator("#source").selectOption("device");
    await page.getByText(/Camera unavailable. Check permission/).waitFor();
    assert.equal(errors.length, 0, errors.join("; "));
    await page.reload();
    await page.evaluate(() => document.fonts.ready);
    await page.locator(".portrait img").first().waitFor();
    await page.waitForTimeout(400);
    await page.evaluate(() => window.scrollTo(0, 0));
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    const bounds = await screen.boundingBox();
    await screen.click({
      position: { x: bounds.width * 0.72, y: bounds.height * 0.42 },
    });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: "screenshots/" + name + ".png",
      fullPage: true,
    });
    console.log(name + " validated");
    await page.close();
  }
} finally {
  await browser.close();
}
