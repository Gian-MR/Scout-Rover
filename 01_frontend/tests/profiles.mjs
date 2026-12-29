import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const detection = new Float32Array(300 * 6);
  detection.set([128, 128, 512, 512, 0.9, 0]);
  await page.route("**/api/vision/yolo", (route) => route.fulfill({ body: Buffer.from(detection.buffer) }));
  let side = false;
  await page.route("**/api/vision/mask", (route) => {
    const mask = Float32Array.from({ length: 256 * 256 }, (_, i) => {
      const x = i % 256, y = Math.floor(i / 256);
      return Number(x >= 32 && x < 224 && Math.abs(y - 128) < (side ? 48 : 96));
    });
    return route.fulfill({ headers: { "X-Mask-Width": "256", "X-Mask-Height": "256" }, body: Buffer.from(mask.buffer) });
  });
  const ui = (id) => page.locator("#" + id);
  await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");
  const buffer = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 320;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "orange";
    ctx.fillRect(0, 0, 320, 320);
    return canvas.toDataURL().split(",")[1];
  }), "base64");
  await ui("source").selectOption("images");
  const yellowCar = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 320;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#222";
    ctx.fillRect(0, 0, 320, 320);
    ctx.fillStyle = "#efdf22";
    ctx.fillRect(120, 100, 80, 120);
    const original = CanvasRenderingContext2D.prototype.fillText;
    window.labels = [];
    CanvasRenderingContext2D.prototype.fillText = function (label, ...args) {
      if (label.includes("Car confidence")) window.labels.push(label);
      return original.call(this, label, ...args);
    };
    return canvas.toDataURL().split(",")[1];
  });
  await ui("imageFiles").setInputFiles({ name: "yellow.png", mimeType: "image/png", buffer: Buffer.from(yellowCar, "base64") });
  await expect(ui("carDetectionStatus")).toContainText("Car detected");
  await ui("screen").click();
  await expect(ui("profileSummary")).toContainText("Losi 8IGHT-T 2.0 · automatic");
  assert.ok(await page.evaluate(() => window.labels.some(label => label.startsWith("Losi 8IGHT-T 2.0"))));
  await ui("screen").click();
  await expect(ui("profileSummary")).toContainText("Generic");
  await page.reload();
  await ui("source").selectOption("images");
  await ui("enableMask").click();
  await ui("profilePanel").locator(":scope > summary").click();
  await expect(ui("profileName")).toHaveValue("Losi 8IGHT-T 2.0");
  const inches = { track: 14, rearTrack: 14, wheelbase: 15.5, length: 21.6, width: 16.3,
    height: 8, wheelRadius: 5 / 2, tireWidth: 2.5, groundClearance: 2.3 };
  for (const [key, value] of Object.entries(inches)) {
    const meters = await ui("profileEditor").locator('[name="' + key + '"]').inputValue();
    assert.ok(Math.abs(Number(meters) - value * 0.0254) < 1e-9, key);
  }
  await ui("profileName").fill("Car A");
  await ui("profileEditor").locator("summary").click();
  await ui("profileEditor").locator('[name="wheelbase"]').fill("0.36");
  await ui("saveProfile").click();
  await expect(ui("profileChoice")).toBeDisabled();
  for (const index of [1, 2]) {
    side = index === 2;
    await ui("imageFiles").setInputFiles({ name: index + ".png", mimeType: "image/png", buffer });
    await expect(ui("carDetectionStatus")).toContainText("Car detected");
    await ui("screen").click();
    await expect(ui("addReference")).toBeEnabled();
    await ui("addReference").click();
    await expect(ui("profileMessage")).toContainText(index + " of 8");
  }
  await ui("profileChoice").selectOption("0");
  await expect(ui("profileSummary")).toContainText("Car A · manual");
  await ui("screen").click();
  await expect(ui("profileSummary")).toContainText("Generic");
  assert.ok(await ui("profilePanel").evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.reload();
  await ui("source").selectOption("images");
  await ui("profilePanel").locator(":scope > summary").click();
  await expect(ui("profileName")).toHaveValue("Car A");
  await expect(ui("profileEditor").locator('[name="wheelbase"]')).toHaveValue("0.36");
  detection.set([32, 160, 288, 480, 0.95, 0, 352, 160, 608, 480, 0.9, 0]);
  await ui("imageFiles").setInputFiles({ name: "two.png", mimeType: "image/png", buffer });
  await expect(ui("carDetectionStatus")).toContainText("Car detected");
  const { width, height } = await ui("screen").boundingBox();
  const select = (sign) => ui("screen").click({
    position: { x: width / 2 + sign * Math.min(width, height) / 4, y: height / 2 },
  });
  await select(-1);
  await ui("profileChoice").selectOption("0");
  await expect(ui("profileSummary")).toContainText("Car A · manual");
  await select(1);
  await expect(ui("carDetectionStatus")).toHaveAttribute("data-state", "confirmed");
  await expect(ui("profileSummary")).toContainText("Generic");
  await ui("deleteProfile").click();
  await expect(ui("profileName")).toHaveValue("");
  await ui("loadEightT").click();
  await ui("saveProfile").click();
  await expect(ui("profileName")).toHaveValue("Losi 8IGHT-T 2.0");
  const slots = ui("profileSlot").locator("option");
  const store = async (value) => {
    await page.evaluate((value) => localStorage.setItem("scout-rover.profiles.v1", value), value);
    await page.reload();
  };
  await store(JSON.stringify([{ name: "Car A" }, { name: "" }, { name: "Car C" }]));
  await expect(slots).toHaveText(["1 · Car A", "2 · Empty", "3 · Car C"]);
  await store(JSON.stringify([{ name: "Car A" }, null, null]));
  await expect(slots).toHaveText(["1 · Car A", "2 · HPI Vorza", "3 · HPI Firestorm"]);
  await store(JSON.stringify([null, { name: "Custom" }, null]));
  await expect(slots).toHaveText(["1 · Empty", "2 · Custom", "3 · HPI Firestorm"]);
  await store(JSON.stringify([null, null, { name: "HPI", wheelbase: 0.3048 }]));
  await expect(slots.nth(2)).toHaveText("3 · HPI Firestorm");
  await store("{bad");
  await expect(slots).toHaveText(["1 · Empty", "2 · Empty", "3 · Empty"]);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(slots).toHaveText(["1 · Losi 8IGHT-T 2.0", "2 · HPI Vorza", "3 · HPI Firestorm"]);
  await ui("source").selectOption("images");
  await ui("profilePanel").locator(":scope > summary").click();
  await ui("profileSlot").selectOption("2");
  await expect(ui("profileName")).toHaveValue("HPI Firestorm");
  const hpi = { track: 10.5, rearTrack: 10.5, wheelbase: 12, length: 20, width: 13,
    height: 6, wheelRadius: 4 / 2, tireWidth: 2, groundClearance: 2 };
  for (const [key, value] of Object.entries(hpi)) {
    const meters = await ui("profileEditor").locator('[name="' + key + '"]').inputValue();
    assert.ok(Math.abs(Number(meters) - value * 0.0254) < 1e-9, key);
  }
  await ui("profileSlot").selectOption("0");
  // Saving, adding a view and deleting another slot keep a manual override.
  detection.fill(0).set([128, 128, 512, 512, 0.9, 0]);
  side = false;
  await ui("enableMask").click();
  await ui("imageFiles").setInputFiles({ name: "override.png", mimeType: "image/png", buffer });
  await expect(ui("carDetectionStatus")).toContainText("Car detected");
  await ui("screen").click();
  await expect(ui("addReference")).toBeEnabled();
  await ui("profileChoice").selectOption("2");
  await expect(ui("profileSummary")).toHaveText("HPI Firestorm · manual");
  await ui("profileChoice").selectOption("0");
  await ui("saveProfile").click();
  await expect(ui("profileSummary")).toHaveText("Losi 8IGHT-T 2.0 · manual");
  await ui("addReference").click();
  await expect(ui("profileMessage")).toContainText("1 of 8");
  await expect(ui("profileSummary")).toHaveText("Losi 8IGHT-T 2.0 · manual");
  await ui("profileChoice").selectOption("generic");
  await ui("profileSlot").selectOption("1");
  await ui("loadVorza").click();
  const vorza = { track: 10.25, rearTrack: 10, wheelbase: 13, length: 19, width: 12,
    height: 7, wheelRadius: 3.5 / 2, tireWidth: 1.6, groundClearance: 1.4 };
  for (const [key, value] of Object.entries(vorza)) {
    const meters = await ui("profileEditor").locator('[name="' + key + '"]').inputValue();
    assert.ok(Math.abs(Number(meters) - value * 0.0254) < 1e-9, key);
  }
  await ui("profileName").fill("Car B");
  await ui("saveProfile").click();
  await expect(ui("profileChoice")).toHaveValue("generic");
  await ui("profileChoice").selectOption("0");
  await ui("deleteProfile").click();
  await expect(ui("profileChoice")).toHaveValue("0");
  await ui("profileSlot").selectOption("0");
  await ui("deleteProfile").click();
  await expect(ui("profileChoice")).toHaveValue("auto");
  await expect(ui("profileSummary")).toHaveText("Generic");
  await ui("profileSlot").selectOption("2");
  await ui("deleteProfile").click();
  await page.reload();
  await expect(slots.nth(2)).toHaveText("3 · Empty");
  await expect(slots.nth(1)).toHaveText("2 · Empty");
  assert.deepEqual(errors, []);
  console.log("Local profiles, masked references, override, unlock, persistence and deletion passed.");
} finally {
  await browser.close();
}
