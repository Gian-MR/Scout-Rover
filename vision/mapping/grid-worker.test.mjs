import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createServer } from "vite";

async function start(t) {
  const server = await createServer({
    root: "01_frontend",
    server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
    optimizeDeps: { noDiscovery: true },
  });
  await server.listen();
  t.after(() => server.close());
  return `http://127.0.0.1:${server.httpServer.address().port}/api/vision/grid`;
}

test("warmup waits for an offline OpenCV worker", async (t) => {
  const url = await start(t);
  const response = await fetch(url);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { state: "ready" });
});

const width = 405, height = 720;
const seed = { corners: [[102, 260], [202, 260], [202, 360], [102, 360]], focal: 570, top: 0.04 };
const tiles = Buffer.alloc(width * height, 235);
for (let y = 0; y < height; y++) {
  if (y % 100 === 60) tiles.fill(0, y * width, (y + 1) * width);
  for (let x = 2; x < width; x += 100) tiles[y * width + x] = 0;
}

function frame(url, metadata, body = tiles) {
  return fetch(url, { method: "POST", body, headers: {
    "Content-Type": "application/octet-stream",
    "X-Grid": JSON.stringify({ width, height, boxes: [], ...metadata }),
  } });
}

test("one calibration tracks later grayscale frames until the floor disappears", async (t) => {
  const url = await start(t);
  const id = randomUUID();
  const anchor = await (await frame(url, { id, seq: 0, seed })).json();
  assert.equal(anchor.state, "anchor");
  assert.equal(anchor.toGrid.length, 3);
  const second = await (await frame(url, { id, seq: 1, boxes: [[5, 5, 190, 200]] })).json();
  assert.equal(second.state, "tracked");
  assert.equal(second.anchor, 0);
  const lost = await (await frame(url, { id, seq: 2 }, Buffer.alloc(tiles.length))).json();
  assert.equal(lost.state, "lost");
  assert.equal(lost.toGrid, null);
  assert.equal((await (await frame(url, { id, seq: 3 })).json()).state, "lost");
});

test("a new seed replaces the previous session, and skipped or duplicate frames cannot advance it", async (t) => {
  const url = await start(t);
  const first = randomUUID(), id = randomUUID();
  assert.equal((await frame(url, { id: first, seq: 0, seed })).status, 200);
  assert.equal((await frame(url, { id, seq: 0, seed })).status, 200);
  assert.equal((await frame(url, { id: first, seq: 1 })).status, 409);
  assert.equal((await frame(url, { id, seq: 2 })).status, 409);
  assert.equal((await (await frame(url, { id, seq: 1 })).json()).state, "tracked");
  assert.equal((await frame(url, { id, seq: 1 })).status, 409);
});

test("malformed metadata and oversized frames do not displace the active tracker", async (t) => {
  const url = await start(t);
  const id = randomUUID();
  const init = { id, seq: 0, seed };
  assert.equal((await frame(url, init)).status, 200);
  for (const invalid of [
    { id: "not-a-uuid" }, { seq: -1 }, { seq: 1 }, { seed: undefined },
    { seed: { ...seed, top: 1 } }, { seed: { ...seed, focal: -10 } },
    { seed: { ...seed, corners: seed.corners.toReversed() } },
    { boxes: [[10, 20, 30]] }, { boxes: [[20, 10, 5, 15]] },
  ]) {
    assert.equal((await frame(url, { ...init, ...invalid })).status, 400, JSON.stringify(invalid));
  }
  assert.equal((await frame(url, init, Buffer.alloc(1))).status, 400);
  assert.equal((await frame(url, init, Buffer.alloc(720 * 720 + 1))).status, 413);
  assert.equal((await (await frame(url, { id, seq: 1 })).json()).state, "tracked");
});

test("uneven media times keep the grid, a repeated time loses it", async (t) => {
  const url = await start(t);
  const id = randomUUID();
  const states = [];
  for (const [seq, timeMs] of [0, 33, 180, 180].entries()) {
    states.push((await (await frame(url, { id, seq, timeMs, ...(seq ? {} : { seed }) })).json()).state);
  }
  assert.deepEqual(states, ["anchor", "tracked", "tracked", "lost"]);
  assert.equal((await frame(url, { id, seq: 0, seed, timeMs: "soon" })).status, 400);
});

test("without a chosen horizon the worker skips clutter above the floor", async (t) => {
  const url = await start(t);
  const { top, ...automatic } = seed;
  const cluttered = Buffer.from(tiles);
  // Slanted edges across the top of the room, unrelated to the tile grid.
  for (let y = 0; y < 100; y++) for (let x = 0; x < width; x++) {
    cluttered[y * width + x] = (x + 2 * y) % 24 < 12 ? 0 : 235;
  }
  const id = randomUUID();
  const anchor = await (await frame(url, { id, seq: 0, seed: automatic }, cluttered)).json();
  assert.equal(anchor.state, "anchor");
  assert.equal((await (await frame(url, { id, seq: 1 }, cluttered)).json()).state, "tracked");
});
