import assert from "node:assert/strict";
import { test } from "node:test";
import { createIdentity, describeCar, lookDistance, looksDiffer } from "../../vision/rover-tracking/rover-identity.js";
import { createRoverAssociation } from "../../vision/rover-tracking/rover-association.js";
import { hasUniquePaint, hpiName, losiName, vorzaName } from "../../vision/rover-tracking/vehicle-profile.js";

const yellow = [225, 220, 30], orange = [235, 95, 25];
const width = 360, height = 360;

// Four tires and a chassis with a painted share of its body, on a pale floor.
function scene(...cars) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set([232, 224, 215, 255], i);
  const fill = (x, y, w, h, color) => {
    for (let v = Math.max(0, y); v < Math.min(height, y + h); v++) {
      for (let u = Math.max(0, x); u < Math.min(width, x + w); u++) data.set(color, 4 * (v * width + u));
    }
  };
  for (const { x, y, color, share } of cars) {
    fill(x + 15, y + 10, 70, 40, [35, 35, 38]);
    fill(x + 15, y + 10, Math.round(70 * share), 40, color);
    for (const [u, v] of [[0, 0], [75, 0], [0, 42], [75, 42]]) fill(x + u, y + v, 25, 18, [20, 20, 22]);
  }
  return { width, height, data };
}
const box = (x, y, w = 110, h = 70) => ({ x: (x - 5) / width, y: (y - 5) / height, width: w / width, height: h / height, confidence: 0.9 });
const describe = (car) => describeCar(scene(car), box(car.x, car.y));
const losi = { x: 40, y: 60, color: yellow, share: 0.6 };
const vorza = { x: 40, y: 60, color: orange, share: 0.6 };
const truck = { x: 40, y: 60, color: orange, share: 0.12 };

test("a car is recognized elsewhere, and cars with another color or paint share are not", () => {
  for (const [mine, ...others] of [[losi, vorza, truck], [vorza, truck, losi], [truck, vorza, losi]]) {
    const identity = createIdentity();
    assert.equal(identity.ready, false);
    for (let i = 0; i < 12; i++) identity.learn(describe({ ...mine, x: 40 + i }));
    assert.equal(identity.classify(describe({ ...mine, x: 180, y: 220 })), "same");
    for (const other of others) assert.notEqual(identity.classify(describe(other)), "same");
    for (const other of others) identity.learnOther(describe(other));
    for (const other of others) assert.equal(identity.classify(describe({ ...other, y: 200 })), "other");
    identity.reset();
    assert.equal(identity.ready, false);
  }
});

test("a box around half a car describes the whole car, and a car cut by the image edge stays partial", () => {
  const identity = createIdentity();
  identity.learn(describe(vorza));
  assert.equal(identity.classify(describeCar(scene(vorza), box(vorza.x, vorza.y, 85, 70))), "same");
  const edge = { ...vorza, x: -45 };
  assert.equal(describeCar(scene(edge), box(5, edge.y, 60, 70)), null);
  assert.equal(identity.classify(null), "partial");
  identity.learnOther(describe(truck));
  assert.equal(identity.classify(null), "partial", "one stray detection is not another car");
  for (let i = 0; i < 4; i++) identity.learnOther(describe(truck));
  assert.equal(identity.classify(null), "unsure");
  assert.equal(describeCar(scene(), box(40, 60)), null, "an empty floor is not a car");
});

test("a lock that drifts onto another car does not learn it", () => {
  const identity = createIdentity();
  for (let i = 0; i < 12; i++) identity.learn(describe(truck));
  for (let i = 0; i < 12; i++) identity.learn(describe(vorza));
  assert.notEqual(identity.classify(describe(vorza)), "same");
});

test("cut off views identify a car only against known others, until it is seen whole", () => {
  const cut = { ...truck, x: width - 75 };
  const view = describeCar(scene(cut), box(cut.x, cut.y, 80, 70), true);
  assert.ok(view);
  const identity = createIdentity();
  identity.learnCutOff(view);
  assert.equal(identity.ready, true);
  assert.equal(identity.complete, false);
  assert.equal(identity.classify(describe(truck)), "unsure");
  identity.learnOther(describe(vorza));
  assert.equal(identity.classify(describe(vorza)), "other");
  identity.learn(describe(truck));
  assert.equal(identity.complete, true);
});

test("a saved paint color is distinctive only if no other profile shares it", () => {
  const profiles = [losiName, vorzaName, hpiName].map((name) => ({ name, views: [] }));
  assert.equal(hasUniquePaint(profiles, 0), true);
  assert.equal(hasUniquePaint(profiles, 1), false);
  assert.equal(hasUniquePaint([null, profiles[1], null], 1), true);
  assert.equal(hasUniquePaint(profiles, 3), false);
  assert.equal(hasUniquePaint([...profiles, { name: "New", views: [] }], 0), false);
  assert.equal(hasUniquePaint([{ name: "New", views: [] }], 0), false);
});

test("two identical cars seen together are never told apart by appearance", () => {
  const identity = createIdentity();
  for (let i = 0; i < 12; i++) identity.learn(describe({ ...vorza, x: 40 + i }));
  assert.equal(identity.classify(describe(vorza)), "same");
  identity.learnOther(describe({ ...vorza, y: 240 }));
  assert.equal(identity.classify(describe(vorza)), "unsure");
});

const rover = { x: 0.2, y: 0.2, width: 0.3, height: 0.2, confidence: 0.6 };
const far = { ...rover, x: 0.65, y: 0.7 };
const decoy = { ...rover, x: 0.21 };
const says = (...entries) => ({ identify: (candidate) => new Map(entries).get(candidate) ?? "unsure" });

function lost() {
  const association = createRoverAssociation();
  association.update([rover], 0);
  association.select(0);
  association.update([], 100);
  association.expire(1300);
  assert.equal(association.observation.state, "lost");
  return association;
}

test("a lost car is locked again anywhere after three matching samples, however long it was gone", () => {
  const association = lost();
  const evidence = says([far, "same"], [decoy, "other"]);
  assert.equal(association.update([decoy, far], 30000, evidence).state, "lost");
  assert.equal(association.update([decoy, far], 30050, evidence).state, "lost");
  assert.deepEqual(association.update([decoy, far], 30100, evidence), { state: "confirmed", box: far, candidates: [decoy] });
});

test("a different car, two matching cars, scattered sightings or a released lock never return", () => {
  const association = lost();
  for (let t = 2000; t < 3000; t += 50) {
    assert.equal(association.update([decoy], t, says([decoy, "other"])).state, "lost");
    assert.equal(association.update([far], t + 10, says()).state, "lost");
    assert.equal(association.update([far, decoy], t + 20, says([far, "same"], [decoy, "same"])).state, "lost");
  }
  for (let t = 4000; t < 9000; t += 700) assert.equal(association.update([far], t, says([far, "same"])).state, "lost");
  const released = createRoverAssociation();
  released.update([rover], 0);
  released.select(0);
  released.deselect();
  for (let t = 50; t < 500; t += 50) assert.equal(released.update([rover], t, says([rover, "same"])).state, "searching");
});

test("another car in the old position cannot take the lock after an interruption", () => {
  for (const verdict of ["unsure", "other", "partial"]) {
    const association = createRoverAssociation();
    association.update([rover], 0);
    association.select(0);
    association.update([], 100, says());
    assert.equal(association.update([decoy], 200, says([decoy, verdict])).box, null, verdict);
    assert.equal(association.update([rover], 250, says([rover, "same"])).box, rover);
  }
});

test("a car cut off at the same edge survives a missed sample, but a different car there does not", () => {
  const cut = { x: 0.8, y: 0.5, width: 0.2, height: 0.2, confidence: 0.9 };
  const next = { ...cut, x: 0.79, width: 0.21 };
  for (const [verdict, time, box] of [["unsure", 200, next], ["other", 200, null], ["unsure", 600, null]]) {
    const association = createRoverAssociation();
    association.update([cut], 0);
    association.select(0);
    association.update([], 100, says());
    assert.equal(association.update([next], time, says([next, verdict])).box, box);
  }
});

test("appearance settles which of two overlapping positions is the selected car", () => {
  const association = createRoverAssociation();
  association.update([rover], 0);
  association.select(0);
  const neighbor = { ...rover, x: 0.33 };
  assert.equal(association.update([neighbor, decoy], 50, says([neighbor, "other"], [decoy, "same"])).box, decoy);
});

test("a much larger car overlapping the selected one cannot take its lock", () => {
  const association = createRoverAssociation();
  const large = { x: 0.12, y: 0.12, width: 0.48, height: 0.32, confidence: 0.9 };
  association.update([rover, large], 0);
  association.select(0);
  assert.equal(association.update([large], 50, says()).box, null);
});

test("a second loose box around the selected car is not another car", () => {
  const association = createRoverAssociation();
  const loose = { ...rover, y: 0.18, height: 0.25 };
  association.update([rover, loose], 0);
  association.select(0);
  assert.equal(association.update([loose, decoy], 50, says()).box, decoy);
  assert.equal(association.update([loose], 100, says()).box, loose);
});

test("a cut off car returns at the same edge only while every other known car is recognized elsewhere", () => {
  const cut = { x: 0.8, y: 0.5, width: 0.2, height: 0.2, confidence: 0.9 };
  const back = { ...cut, x: 0.79, width: 0.21 };
  const [first, second] = [{ ...rover, y: 0.1 }, { ...rover, y: 0.75 }];
  const evidence = says([first, "other"], [second, "other"]);
  for (const [boxes, time, box] of [
    [[first, second, back], 900, back],
    // The second car may be the one at the edge.
    [[first, back], 900, null],
    [[first, second, { ...back, x: 0, width: 0.21 }], 900, null],
    [[first, second, back], 1400, null],
  ]) {
    const association = createRoverAssociation();
    association.update([cut], 0);
    association.select(0);
    association.update([first, second], 300, evidence);
    assert.equal(association.update(boxes, time, evidence).box, box);
  }
});

test("a car known to be another one keeps that label while it is only partly recognized", () => {
  const association = createRoverAssociation();
  const own = { x: 0.7, y: 0.4, width: 0.3, height: 0.2, confidence: 0.9 };
  const other = { ...own, y: 0.25 };
  association.update([own], 0);
  association.select(0);
  association.update([other], 100, { ...says([other, "other"]), resembles: () => true });
  for (let t = 200; t < 1000; t += 100) {
    const next = { ...other };
    assert.equal(association.update([next], t, { ...says([next, "partial"]), resembles: () => true }).box, null);
  }
});

test("a lost car recognized twice returns even if the image edge then cuts it off", () => {
  const association = lost();
  const cut = { ...far, width: 0.35 };
  association.update([far], 2000, says([far, "same"]));
  association.update([far], 2100, says([far, "same"]));
  assert.equal(association.update([cut], 2200, says()).box, cut);
  const once = lost();
  once.update([far], 2000, says([far, "same"]));
  for (let t = 2100; t < 2500; t += 100) assert.equal(once.update([{ ...cut }], t, says()).box, null);
});

test("a close match returns only while every other known car is in view elsewhere", () => {
  const [first, second] = [{ ...rover, y: 0.05 }, { ...rover, y: 0.75 }];
  const lean = (box) => box === far ? "mine" : null;
  for (const [boxes, found] of [[[first, second, far], true], [[first, far], false]]) {
    const association = createRoverAssociation();
    const evidence = { ...says([first, "other"], [second, "other"]), lean };
    association.update([rover], 0);
    association.select(0);
    association.update([first, second], 100, evidence);
    association.expire(1300);
    for (const t of [2000, 2100, 2200]) association.update(boxes, t, evidence);
    assert.equal(association.observation.box, found ? far : null);
  }
});

test("a view leans toward the selected car only if a similar car is already known", () => {
  const identity = createIdentity();
  identity.learn(describe(vorza));
  assert.equal(identity.lean(describe(vorza)), null);
  identity.learnOther(describe(losi));
  assert.equal(identity.lean(describe(vorza)), "clear");
  assert.equal(identity.lean(describe({ ...vorza, share: 0.4 })), null);
  assert.equal(identity.lean(describe(losi)), "theirs");
});

test("a car seen beside the locked one cannot take its place later by looking alike", () => {
  const own = { x: 0.2, y: 0.1, width: 0.3, height: 0.2, confidence: 0.9 };
  const beside = { ...own, y: 0.6 };
  const follow = (leaning) => {
    const association = createRoverAssociation();
    association.update([own, beside], 0);
    association.select(0);
    association.update([own, beside], 50, says([own, "same"]));
    let box = { ...beside };
    // It moves with the camera and is measured in every sample.
    for (let t = 100; t <= 1900; t += 100) {
      box = { ...box, y: box.y - 0.01 };
      association.expire(t);
      association.update([box], t, { ...says([box, "same"]), lean: () => leaning });
      if (association.observation.box) return "taken";
    }
    return "free";
  };
  assert.equal(follow(null), "free");
  assert.equal(follow("clear"), "taken");
});

test("a part of another car is not the selected car", () => {
  const association = createRoverAssociation();
  const whole = { x: 0.2, y: 0.45, width: 0.5, height: 0.3, confidence: 0.9 };
  const part = { x: 0.25, y: 0.46, width: 0.3, height: 0.2, confidence: 0.8 };
  association.update([{ ...rover, y: 0.4 }], 0);
  association.select(0);
  assert.equal(association.update([whole, part], 100, says([whole, "other"])).box, null);
});

test("a quick camera turn that puts a neighbor where the selected car was does not move the lock", () => {
  // Both cars shift by the same amount between samples.
  const at = (x, y, moved) => ({ x, y: y - moved, width: 0.45, height: 0.2, confidence: 0.9 });
  const association = createRoverAssociation();
  association.update([at(0.27, 0.41, 0), at(0.55, 0.55, 0)], 0);
  association.select(0);
  association.update([at(0.27, 0.41, 0.17), at(0.55, 0.55, 0.17)], 80, says());
  association.update([at(0.27, 0.41, 0.34), at(0.55, 0.55, 0.34)], 160, says());
  const neighbor = at(0.55, 0.55, 0.51);
  assert.equal(association.update([neighbor], 240, says()).box, null);
  assert.equal(association.update([{ ...neighbor, y: 0, height: 0.1 }], 320, says()).box, null);
});

test("paint alone tells cut off cars apart", () => {
  const cut = (car) => describeCar(scene({ ...car, x: -30 }), box(5, car.y, 75, 70), true);
  const identity = createIdentity();
  identity.learn(describe(vorza));
  assert.equal(identity.compare(null).verdict, "blank");
  assert.equal(identity.compare(cut(losi)).verdict, "foreign");
  assert.equal(identity.compare(describe(truck)).verdict, "foreign", "far less paint than this car ever shows");
  assert.equal(identity.compare(describe({ ...vorza, share: 0.35 })).verdict, null, "one color, and no other car known");
  const similar = { ...vorza, share: 0.35 };
  identity.learnOther(describe(similar));
  assert.equal(identity.compare(describe(similar)).verdict, "theirs");
  const { own, other } = identity.compare(describe({ ...vorza, y: 200 }));
  assert.ok(own < 0.05 && other > own + 0.05);
  // A whole car is left to classify, which also compares the layout.
  assert.equal(identity.compare(describe(vorza)).verdict, "mine");
  assert.equal(identity.compare(describe(vorza), false).verdict, null);
});

test("two cars of one color are told apart together when neither is recognized alone", () => {
  const own = { x: 0.1, y: 0.7, width: 0.6, height: 0.3, confidence: 0.9 };
  const rival = { ...own, y: 0.1 };
  const paints = new Map([[own, { verdict: null, own: 0.07, other: 0.06 }], [rival, { verdict: null, own: 0.27, other: 0.1 }]]);
  const run = (boxes, { whole = true, look = (box) => paints.get(box), verdicts = [] } = {}) => {
    const association = createRoverAssociation();
    const seen = { ...rover, x: 0.6 };
    association.update([rover, seen], 0);
    association.select(0);
    association.update([rover, seen], 100, { ...says([rover, "same"], ...(whole ? [[seen, "other"]] : [])),
      color: () => ({ verdict: null, own: 0.3, other: 0.02 }) });
    association.expire(1400);
    for (const t of [2000, 2100, 2200]) association.update(boxes, t, { ...says(...verdicts), color: look });
    return association.observation.box;
  };
  assert.equal(run([own, rival]), own);
  assert.equal(run([own]), null, "alone it could be the rival");
  assert.equal(run([rival]), null);
  assert.equal(run([own, rival], { whole: false }), own, "the rival was only ever seen cut off");
  const unknown = (box) => ({ ...paints.get(box), other: Infinity });
  assert.equal(run([own, rival], { whole: false, look: unknown }), null, "no rival was ever seen");
  // Together they outweigh a rival that looks like the selected car on its own.
  assert.equal(run([own, rival], { verdicts: [[rival, "same"]] }), own);
});

test("a cut off car of another color cannot take the place of the selected one", () => {
  const edge = { x: 0, y: 0.5, width: 0.3, height: 0.2, confidence: 0.9 };
  for (const [verdict, kept] of [[null, true], ["foreign", false], ["theirs", false]]) {
    const association = createRoverAssociation();
    association.update([edge], 0);
    association.select(0);
    const next = { ...edge, y: 0.52 };
    association.update([next], 100, { identify: () => "partial", color: () => ({ verdict, own: 0.05, other: 0.05 }) });
    assert.equal(association.observation.box, kept ? next : null);
  }
});

test("cars that only look alike from different sides are not twins", () => {
  for (const [now, verdict] of [[describe({ ...vorza, share: 0.9 }), "same"], [describe(vorza), "unsure"]]) {
    const identity = createIdentity();
    identity.learn(describe(vorza));
    identity.learn(describe({ ...vorza, share: 0.9 }));
    // The neighbor matches an old view. Only the view in the same sample counts.
    identity.learnOther(describe({ ...vorza, y: 200 }), now);
    assert.equal(identity.classify(describe({ ...vorza, share: 0.9 })), verdict);
  }
});

test("a sudden change of looks at the same position is another car", () => {
  const look = (car, cutOff = false) => ({ view: describe(car), cutOff });
  assert.equal(looksDiffer(look(vorza), look({ ...vorza, x: 60 })), false);
  assert.equal(looksDiffer(look(vorza), look(truck)), true);
  assert.equal(looksDiffer(look(vorza), { view: null, cutOff: true }), false, "no paint proves nothing");
  assert.equal(lookDistance(look(vorza), { view: null, cutOff: true }), Infinity);
  for (const [next, kept] of [[vorza, true], [truck, false]]) {
    const association = createRoverAssociation();
    const after = { ...rover, y: 0.22 };
    const looks = new Map([[rover, look(vorza)], [after, look(next)]]);
    association.update([rover], 0, { ...says(), look: (box) => looks.get(box) });
    association.select(0);
    association.update([rover], 50, { ...says([rover, "same"]), look: (box) => looks.get(box) });
    association.update([after], 150, { ...says(), look: (box) => looks.get(box) });
    assert.equal(association.observation.box, kept ? after : null);
  }
});

test("a lost car is not replaced by one that looks like its neighbor did a moment ago", () => {
  const look = (car) => ({ view: describe(car), cutOff: false });
  const beside = { ...rover, y: 0.7 };
  for (const [seen, found] of [[truck, false], [vorza, true]]) {
    const association = createRoverAssociation();
    const looks = new Map([[rover, look(vorza)], [beside, look(truck)], [far, look(seen)]]);
    const evidence = (...entries) => ({ ...says(...entries), look: (box) => looks.get(box) });
    association.update([rover, beside], 0);
    association.select(0);
    association.update([rover, beside], 100, evidence([rover, "same"]));
    association.expire(1400);
    for (const t of [1500, 1600, 1700]) association.update([far], t, evidence([far, "same"]));
    assert.equal(association.observation.box, found ? far : null);
  }
});

test("the lock goes to where the car is recognized, not to a neighbor near its old position", () => {
  const color = () => ({ verdict: null, own: 0.05, other: 0.05 });
  const neighbor = { ...rover, x: 0.3 };
  const association = createRoverAssociation();
  association.update([rover], 0);
  association.select(0);
  association.update([neighbor, far], 100, { ...says([far, "same"]), color });
  assert.notEqual(association.observation.box, neighbor);
});

test("a box without paint needs more than a nearby position", () => {
  for (const [x, kept] of [[0.22, true], [0.38, false]]) {
    const association = createRoverAssociation();
    const next = { ...rover, x };
    association.update([rover], 0);
    association.select(0);
    association.update([next], 100, { ...says(), color: () => ({ verdict: "blank", own: Infinity, other: Infinity }) });
    assert.equal(association.observation.box, kept ? next : null);
  }
});

test("a small box inside a car recognized twice does not finish its return", () => {
  const large = { x: 0, y: 0.2, width: 1, height: 0.56, confidence: 0.9 };
  const corner = { x: 0.7, y: 0.2, width: 0.3, height: 0.27, confidence: 0.9 };
  for (const [last, found] of [[{ ...large, y: 0.22 }, true], [corner, false]]) {
    const association = createRoverAssociation();
    association.update([rover], 0);
    association.select(0);
    association.expire(1400);
    for (const t of [1500, 1600]) association.update([large], t, says([large, "same"]));
    association.update([last], 1700, says());
    assert.equal(association.observation.box, found ? last : null);
  }
});

test("a turning camera rules out the old position only once another car was seen", () => {
  for (const [verdict, kept] of [["partial", true], ["unsure", false]]) {
    const association = createRoverAssociation();
    const at = (x) => ({ x, y: 0.4, width: 1 - x, height: 0.3, confidence: 0.9 });
    const evidence = { identify: () => verdict };
    association.update([at(0.8)], 0, evidence);
    association.select(0);
    association.update([at(0.88)], 50, evidence);
    // The car comes back in at the edge where it was leaving.
    association.update([at(0.86)], 150, evidence);
    assert.equal(association.observation.box?.x ?? null, kept ? 0.86 : null);
  }
});

test("paint of a car only seen cut off keeps that car from passing as the selected one", () => {
  const selected = { ...vorza, share: 0.5 }, neighbor = { ...vorza, share: 0.4 };
  for (const [noticed, verdict] of [[false, "same"], [true, "unsure"]]) {
    const identity = createIdentity((index) => index === 0);
    identity.learn(describe(selected), 0);
    if (noticed) identity.noticeCutOff(describe(neighbor));
    assert.equal(identity.classify(describe(neighbor), 0), verdict);
    assert.equal(identity.classify(describe(selected), 0), "same");
  }
});
