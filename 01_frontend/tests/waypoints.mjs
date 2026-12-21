import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 960 } });
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(process.env.STATION_URL || "http://127.0.0.1:5173");
    const ui = (id) => page.locator("#" + id);
    const screen = ui("screen");
    await ui("waypoint").click();
    await screen.press("Enter");
    await screen.press("ArrowRight");
    await screen.press("Enter");
    await expect(ui("waypointList").locator("li")).toHaveCount(2);
    await ui("undoWaypoint").click();
    await expect(ui("waypointList").locator("li")).toHaveCount(1);
    await ui("clear").click();
    const select = async (x, y) => {
      await screen.scrollIntoViewIfNeeded();
      const bounds = await screen.boundingBox();
      const unit = Math.min(bounds.width / 40, bounds.height / 24);
      await screen.click({ position: {
        x: bounds.width / 2 + (x - 19.5) * unit,
        y: bounds.height / 2 + (y - 11.5) * unit,
      } });
    };
    await select(13, 13);
    await ui("waypoint").click();
    await select(16, 10);
    await expect(ui("state")).toHaveText("Ready");
    await expect(ui("waypointList").locator("li")).toHaveCount(2);
    const download = page.waitForEvent("download");
    await ui("exportScenario").click();
    const config = JSON.parse(await readFile(await (await download).path(), "utf8"));
    assert.deepEqual(config.goals, [{ x: 6.75, y: 6.75 }, { x: 8.25, y: 5.25 }]);
    assert.deepEqual(config.goal, config.goals[0]);
    assert.ok(await ui("missionControls").evaluate((el) => el.scrollWidth <= el.clientWidth));
    await ui("run").click();
    await expect(ui("state")).toHaveText("Running");
    await ui("run").click();
    await expect(ui("state")).toHaveText("Paused");
    await ui("run").click();
    await expect(ui("state")).toHaveText("Arrived", { timeout: 9000 });
    await expect(ui("run")).toBeDisabled();
    await ui("clear").click();
    await ui("waypoint").click();
    await select(13, 13);
    await select(39, 23);
    await expect(ui("run")).toBeDisabled();
    await expect(ui("hint")).toContainText("Waypoint 2");
    await ui("undoWaypoint").click();
    await expect(ui("run")).toBeEnabled();
    await ui("goal").click();
    await select(16, 10);
    await expect(ui("waypointList")).toBeHidden();
    await ui("source").selectOption("images");
    await expect(ui("waypoint")).toBeHidden();
    await expect(ui("run")).toBeDisabled();
    assert.deepEqual(errors, []);
    console.log(width, "ordered waypoints, pause, resume, refusal, undo and export passed");
    await page.close();
  }
} finally {
  await browser.close();
}
