import assert from "node:assert/strict";
import { test } from "node:test";
import { estimateRoverContacts } from "../../vision/rover-tracking/rover-contacts.js";
import { extractContacts } from "../../vision/rover-tracking/extract-contacts.js";

function crop() {
  const width = 160, height = 140;
  const data = new Uint8ClampedArray(width * height * 4).fill(230);
  for (const [cx, cy] of [[25, 28], [135, 28], [135, 112], [25, 112]]) {
    for (let y = cy - 16; y <= cy + 16; y++) for (let x = cx - 16; x <= cx + 16; x++) {
      const radius = Math.hypot(x - cx, y - cy);
      if (radius > 16) continue;
      data.set(cy > 70 && radius < 11 ? [200, 175, 32, 255] : [29, 30, 31, 255], 4 * (y * width + x));
    }
  }
  return { width, height, data };
}

test("a crop yields bottom edges in wheel order even on painted rims", () => {
  const { wheels, contacts, front } = estimateRoverContacts(crop());
  assert.equal(front, null);
  assert.equal(contacts.length, 4);
  for (const [index, p] of contacts.entries()) {
    assert.equal(p.x, wheels[index].x);
    assert.ok(Math.abs(p.y - (wheels[index].y > 70 ? 128 : 44)) < 1);
  }
});

test("only a unique yellow car supplies source pixels, regardless of detector order", () => {
  const yellow = { ...crop(), box: [40, 50, 360, 330] };
  for (let y = 42; y < 98; y++) for (let x = 45; x < 115; x++) {
    yellow.data.set([210, 199, 40, 255], 4 * (y * yellow.width + x));
  }
  const orange = { ...yellow, box: [410, 50, 730, 330], data: yellow.data.slice() };
  for (let i = 0; i < orange.data.length; i += 4) {
    if (orange.data[i] >= 200 && orange.data[i + 2] < 55) orange.data[i + 1] = 90;
  }
  const row = extractContacts([orange, yellow, yellow]);
  assert.deepEqual(row.box, yellow.box);
  assert.ok(row.contacts.some(p => p && Math.abs(p.x - 91) < 1 && Math.abs(p.y - 307) <= 2));
  assert.equal(extractContacts([orange]).contacts, null);
  assert.equal(extractContacts([yellow, { ...yellow, box: orange.box }]).contacts, null);
});

test("steep views with foreshortened tread still return supported contacts", () => {
  const { width, height, data } = crop();
  for (let y = 0; y < height; y++) {
    if (Math.min(Math.abs(y - 28), Math.abs(y - 112)) > 9) data.fill(230, y * width * 4, (y + 1) * width * 4);
  }
  const { contacts } = estimateRoverContacts({ width, height, data });
  assert.equal(contacts.filter(Boolean).length, 4);
});

test("a painted rim off-center on the visible tire does not pull contact onto its edge", () => {
  const image = crop();
  for (let y = 96; y <= 128; y++) for (let x = 9; x <= 41; x++) {
    if (Math.hypot(x - 25, y - 112) > 16) continue;
    image.data.set(Math.hypot(x - 18, y - 117) < 10 ? [200, 175, 32, 255] : [29, 30, 31, 255],
      4 * (y * image.width + x));
  }
  const { contacts } = estimateRoverContacts(image);
  assert.ok(contacts.some(p => p && Math.abs(p.x - 25) < 3 && Math.abs(p.y - 128) < 2));
});

test("a neighboring car's wheel cannot replace a hidden tire on a distorted footprint", () => {
  const { width, height, data } = crop();
  for (let y = 10; y < 46; y++) data.fill(230, y * width * 4, (y * width + 45) * 4);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    if (Math.hypot(x - 16, y - 16) < 14) data.set([19, 19, 25, 255], 4 * (y * width + x + 48));
  }
  assert.equal(estimateRoverContacts({ width, height, data }), null);
});

test("a small yellow hood on an overexposed shell identifies the front axle", () => {
  const image = crop();
  // Low saturation and a small panel leave little paint evidence at full-crop scale.
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i] === 200) image.data.set([33, 35, 39, 255], i);
  }
  for (let y = 58; y < 82; y++) for (let x = 105; x < 135; x++) {
    image.data.set([251, 245, 178, 255], 4 * (y * image.width + x));
  }
  const row = extractContacts([{ ...image, box: [0, 0, 160, 140] }]);
  assert.ok(row.wheels);
  assert.ok(row.front === 0 || row.front === 1);
  assert.ok(row.wheels[2 * row.front].x > 100);
});

test("a neighboring car's large rim does not hide a smaller supported fourth tire", () => {
  const width = 160, height = 120;
  const data = new Uint8ClampedArray(width * height * 4).fill(230);
  for (const [cx, cy, r] of [[22, 60, 16], [91, 89, 16], [140, 52, 16], [71, 28, 8], [11, 13, 14]]) {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const radius = Math.hypot(x - cx, y - cy);
      if (radius > r) continue;
      data.set(cx === 11 && radius < 11 ? [205, 200, 25, 255] : [35, 35, 35, 255], 4 * (y * width + x));
    }
  }
  assert.ok(estimateRoverContacts({ width, height, data })?.wheels.some(p => p.x > 60 && p.x < 80 && p.y < 35));
});
