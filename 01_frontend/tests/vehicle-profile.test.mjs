import { test } from "node:test";
import assert from "node:assert/strict";
import { createProfileMatcher, matchRoverPaint, describeVehicle, vehicleProfile, addReference } from "../../vision/rover-tracking/vehicle-profile.js";

const box = { x: 0.2, y: 0.2, width: 0.5, height: 0.5 };
const yellow = [245, 216, 20], orange = [231, 93, 23], black = [16, 17, 17], green = [20, 240, 10];
function view(color, side = false, background = black, bounds = box) {
  const width = 64, height = 64;
  const values = new Float32Array(width * height);
  const data = new Uint8ClampedArray(values.length * 4);
  for (let i = 0; i < values.length; i++) {
    const x = i % width, y = Math.floor(i / width);
    values[i] = x >= 8 && x < 56 && y >= (side ? 20 : 8) && y < (side ? 44 : 56);
    data.set(values[i] ? color : background, i * 4);
  }
  return describeVehicle({ width, height, data }, values, bounds);
}
const profile = (name, color) => vehicleProfile({ name, views: [view(color), view(color, true)], wheelbase: 0.35 });
const gallery = [profile("Buggy", yellow), profile("Truck", black), profile("Orange", orange)];

test("masked retrieval needs distinct views and ignores the floor", () => {
  const match = createProfileMatcher();
  assert.deepEqual(view(yellow, true, green), view(yellow, true));
  assert.equal(match.update(gallery, view(yellow)), null);
  assert.equal(match.update(gallery, view(yellow)), null);
  assert.equal(match.update(gallery, view(yellow, true, green)), 0);
  assert.equal(match.update(gallery, view(yellow, true)), 0);
  assert.equal(match.update(gallery, view(green)), null, "changed shell invalidates the dimensions");
  assert.equal(match.update(gallery, view(green, true)), null, "fourth vehicle stays generic");
});

test("similar shells, crossing cars, partial views and loss all withhold a match", () => {
  const match = createProfileMatcher();
  const similar = [gallery[0], profile("Other", [244, 214, 22])];
  assert.equal(match.update(similar, view(yellow)), null);
  assert.equal(match.update(similar, view(yellow, true)), null);
  assert.equal(match.update(gallery, view(orange)), null);
  assert.equal(match.update(gallery, view(black, true)), null);
  assert.equal(match.update(gallery, view(black)), 1);
  const partial = view(black, false, green, { ...box, x: 0 });
  assert.equal(partial, null);
  assert.equal(match.update(gallery, partial), null);
  assert.equal(match.update(gallery, view(black, true)), null);
  match.reset();
  assert.equal(match.update(gallery, view(black)), null);
});

test("profiles never invent measurements or reuse invalid data", () => {
  assert.deepEqual(vehicleProfile({ name: "  Test  ", wheelbase: "", rawPhoto: "discard" }), { name: "Test", views: [] });
  for (const bad of [{ name: "" }, { name: "Car", wheelRadius: -1 }, { name: "Car", views: [null] },
    { name: "Car", wheelbase: 1, length: 0.7 }]) assert.throws(() => vehicleProfile(bad));
  const first = addReference(vehicleProfile({ name: "Test" }), view(orange));
  assert.throws(() => addReference(first, view(orange)), /different/);
  assert.throws(() => addReference(first, null));
  assert.equal(first.views.length, 1);
  assert.equal(createProfileMatcher().update([first], view(orange)), null);
});

test("shared dark tires do not overwhelm contrasting paint on a small part of the shell", () => {
  function painted(amount, side) {
    const bins = view(black, side);
    bins[0] -= amount;
    bins[5] = amount;
    return bins;
  }
  const profiles = [0.04, 0.10].map((amount, i) =>
    vehicleProfile({ name: "Car " + i, views: [painted(amount, false), painted(amount, true)] }));
  const matcher = createProfileMatcher();
  assert.equal(matcher.update(profiles, painted(0.10, false)), null);
  assert.equal(matcher.update(profiles, painted(0.10, true)), 1);
});

test("two underlit views can match with a strong alternative comparison but never in isolation", () => {
  function shaded(side) {
    const bins = view(yellow, side);
    const paint = bins.indexOf(1);
    bins[paint] -= 0.04;
    bins[0] += 0.04;
    return bins;
  }
  const match = createProfileMatcher();
  assert.equal(match.update([gallery[0]], shaded(false)), null);
  assert.equal(match.update([gallery[0]], shaded(true)), null);
  match.reset();
  assert.equal(match.update(gallery, shaded(false)), null);
  assert.equal(match.update(gallery, shaded(false)), null);
  assert.equal(match.update(gallery, shaded(true)), 0);
  assert.equal(match.update(gallery, view(green, true)), null);
});

test("click matching distinguishes the yellow Losi, saved orange paint and ambiguous cars", () => {
  const losi = vehicleProfile({ name: "Losi 8IGHT-T 2.0" });
  const paint = color => {
    const data = new Uint8ClampedArray(400);
    for (let i = 0; i < 100; i++) data.set(i % 4 ? black : color, i * 4);
    return data;
  };
  assert.equal(matchRoverPaint([losi, null], paint(yellow)), 0);
  const vorza = vehicleProfile({ name: "HPI Vorza" });
  assert.equal(matchRoverPaint([losi, vorza], paint(orange)), 1);
  assert.equal(matchRoverPaint([losi, vorza], paint([210, 20, 20])), null);
  assert.equal(matchRoverPaint([losi, vorza, gallery[2]], paint(orange)), null);
  assert.equal(matchRoverPaint([losi], paint(orange)), null);
  assert.equal(matchRoverPaint([losi, gallery[2]], paint(orange)), 1);
  assert.equal(matchRoverPaint([losi, gallery[0]], paint(yellow)), null);
  assert.equal(matchRoverPaint([losi], paint(black)), null);
});

test("orange panel coverage distinguishes the Vorza from HPI end markings", () => {
  const cars = ["HPI Vorza", "HPI Firestorm"].map(name => vehicleProfile({ name }));
  function crop(count, start) {
    const data = new Uint8ClampedArray(64 * 64 * 4);
    for (let i = 0; i < 4096; i++) {
      const color = i >= start && i < start + count ? [215, 54, 25] : i < 1600 ? black : [182, 180, 178];
      data.set(color, 4 * i);
    }
    return data;
  }
  assert.equal(matchRoverPaint(cars, crop(340, 1700)), 0);
  assert.equal(matchRoverPaint(cars, crop(92, 450)), 1);
  assert.equal(matchRoverPaint(cars, crop(92, 2000)), null);
  assert.equal(matchRoverPaint(cars, crop(12, 450)), null);
});

test("an angled Vorza with floor padding still matches when orange covers only 3% of the crop", () => {
  const data = new Uint8ClampedArray(64 * 64 * 4);
  for (let i = 0; i < 4096; i++) {
    const color = i < 987 ? black : i < 1125 ? orange : i < 1236 ? [100, 205, 255] : [182, 180, 178];
    data.set(color, i * 4);
  }
  const cars = ["HPI Vorza", "HPI Firestorm"].map(name => vehicleProfile({ name }));
  assert.equal(matchRoverPaint(cars, data), 0);
});
