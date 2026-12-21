import assert from "node:assert/strict";
import { addReference } from "../../vision/rover-tracking/vehicle-profile.js";

export function photoGallery(views, omit = null) {
  const cars = [...new Set(views.map((item) => item.car))];
  assert.equal(cars.length, 3);
  return cars.map((name) => {
    if (name === omit) return null;
    let profile = { name, views: [] };
    for (const item of views.filter((v) => v.car === name && v.view)) {
      try { profile = addReference(profile, item.view); } catch (error) {
        if (!/different viewing angle|eight views saved/.test(error.message)) throw error;
      }
    }
    assert.ok(profile.views.length >= 2, "Too few reference photos for " + name);
    return profile;
  });
}
