// Tells one selected car from other cars and background by paint amount, hue and layout.
const grid = 64;
const margin = 0.4;
const link = 2;
// Hue anchors in degrees, denser where shells differ: red, orange, amber, yellow, lime...
const anchors = [0, 22, 42, 62, 85, 130, 180, 225, 280, 325, 360];
const hues = anchors.length - 1;
const rings = 4;
const layoutWeight = 0.25;

const thresholds = {
  accept: 0.09, acceptKnown: 0.13, lookalike: 0.25, reject: 0.35, margin: 0.05,
  // A turned car drifts from its remembered views. Matching a saved paint
  // profile allows more distance, and a paint no other profile has, more still.
  twin: 0.07, acceptPaint: 0.16, acceptRarePaint: 0.24, clearer: 1.6, apart: 0.12, similar: 0.2, obvious: 2.5,
  novel: 0.05, sudden: 0.2, settled: 10, company: 3, views: 20,
  // Paint amount and hue alone, for cars cut off by the image edge.
  hue: 0.6, paint: 0.03, near: 0.09, gap: 0.05, foreign: 0.35,
  // One car hardly changes between samples, and another car always does.
  changed: 0.15, changedPaint: 0.13,
};

const ramp = (value, from, to) => Math.min(1, Math.max(0, (value - from) / (to - from)));

// Returns null when there is no complete, painted, car-like object in the box.
// Set cutOff to also describe a car that continues past the image or the crop.
export function describeCar({ width, height, data }, box, cutOff = false) {
  const boxW = box.width * width, boxH = box.height * height;
  const boxL = Math.max(0, box.x * width), boxR = Math.min(width, box.x * width + boxW);
  const boxT = Math.max(0, box.y * height), boxB = Math.min(height, box.y * height + boxH);
  if (!(boxR - boxL >= 20 && boxB - boxT >= 20)) return null;

  // Look past the box. A detector crop can cut a car in half, and half a
  // Firestorm has the same paint ratio as a whole Vorza.
  const left = Math.max(0, boxL - margin * boxW), right = Math.min(width, boxR + margin * boxW);
  const top = Math.max(0, boxT - margin * boxH), bottom = Math.min(height, boxB + margin * boxH);
  const step = Math.max(1, Math.max(right - left, bottom - top) / grid);
  const cols = Math.floor((right - left) / step), rows = Math.floor((bottom - top) / step), size = cols * rows;

  const at = new Uint32Array(size), light = new Uint16Array(256);
  for (let y = 0, i = 0; y < rows; y++) {
    const row = Math.floor(top + (y + 0.5) * step) * width;
    for (let x = 0; x < cols; x++, i++) {
      const p = at[i] = 4 * (row + Math.floor(left + (x + 0.5) * step));
      light[Math.max(data[p], data[p + 1], data[p + 2])]++;
    }
  }
  // The brightest tenth, normally floor, sets the exposure.
  let white = 255;
  for (let seen = light[255]; white > 110 && seen < size * 0.1;) seen += light[--white];

  // Pale floor is neither painted nor dark, so it never counts.
  const paint = new Float32Array(size), dark = new Float32Array(size), solid = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    const r = data[at[i]], g = data[at[i] + 1], b = data[at[i] + 2];
    const peak = Math.max(r, g, b), range = peak - Math.min(r, g, b), shade = peak / white;
    if (range > 0.14 * white) paint[i] = ramp(range / peak, 0.35, 0.5);
    dark[i] = (1 - paint[i]) * ramp(-shade, -0.5, -0.38);
    solid[i] = paint[i] + dark[i] >= 0.5 || shade < 0.6 ? 1 : 0;
  }

  // Keep only the most central connected object, not its neighbours.
  const part = new Uint16Array(size), queue = new Uint32Array(size);
  const midX = (boxL + boxR) / 2, midY = (boxT + boxB) / 2;
  let cells = [], best = 0;
  for (let seed = 0, parts = 0; seed < size; seed++) {
    if (!solid[seed] || part[seed]) continue;
    let count = 1, central = 0;
    queue[0] = seed;
    part[seed] = ++parts;
    for (let q = 0; q < count; q++) {
      const x = queue[q] % cols, y = (queue[q] - x) / cols;
      central += Math.max(0, 1 - Math.hypot(
        2 * (left + (x + 0.5) * step - midX) / (boxR - boxL), 2 * (top + (y + 0.5) * step - midY) / (boxB - boxT)));
      for (let v = Math.max(0, y - link); v <= Math.min(rows - 1, y + link); v++) {
        for (let u = Math.max(0, x - link); u <= Math.min(cols - 1, x + link); u++) {
          const next = v * cols + u;
          if (!solid[next] || part[next]) continue;
          part[next] = parts;
          queue[count++] = next;
        }
      }
    }
    if (central > best) {
      best = central;
      cells = queue.slice(0, count);
    }
  }

  let mass = 0, painted = 0, cx = 0, cy = 0, cut = 0;
  for (const i of cells) {
    const x = i % cols, y = (i - x) / cols, m = paint[i] + dark[i];
    mass += m;
    painted += paint[i];
    cx += m * x;
    cy += m * y;
    if (!x || !y || x === cols - 1 || y === rows - 1) cut++;
  }
  // Partial cars look like other cars, and unpainted ones like any dark object.
  if (cells.length < 70 || cut > (cutOff ? 1.3 : 0.15) * Math.sqrt(cells.length) || painted < 0.015 * mass) return null;
  cx /= mass;
  cy /= mass;
  let spread = 0;
  for (const i of cells) {
    const x = i % cols;
    spread += (paint[i] + dark[i]) * ((x - cx) ** 2 + ((i - x) / cols - cy) ** 2);
  }
  spread = Math.sqrt(spread / mass);

  // [dark share, paint share per hue, paint share per distance from the center]
  const view = new Float32Array(1 + hues + rings);
  view[0] = 1 - painted / mass;
  for (const i of cells) {
    if (!paint[i]) continue;
    const r = data[at[i]], g = data[at[i] + 1], b = data[at[i] + 2];
    const peak = Math.max(r, g, b), range = peak - Math.min(r, g, b);
    const hue = 60 * (((peak === r ? (g - b) / range : peak === g ? 2 + (b - r) / range : 4 + (r - g) / range) + 6) % 6);
    let h = 0;
    while (hue >= anchors[h + 1]) h++;
    const t = ramp(hue, anchors[h], anchors[h + 1]);
    view[1 + h] += paint[i] * (1 - t) / mass;
    view[1 + (h + 1) % hues] += paint[i] * t / mass;

    const x = i % cols, y = (i - x) / cols;
    const ring = Math.min(rings - 1, 2 * Math.hypot(x - cx, y - cy) / spread), k = Math.floor(ring);
    view[1 + hues + k] += paint[i] * (1 - ring + k) / painted;
    if (k + 1 < rings) view[2 + hues + k] += paint[i] * (ring - k) / painted;
  }
  // Square roots (Hellinger distance) keep small paint patches visible beside a dark chassis.
  for (let i = 0; i < view.length; i++) view[i] = Math.sqrt(view[i]) * (i > hues ? layoutWeight : 1);
  return view;
}

function distance(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] - b[i]) ** 2;
  return Math.sqrt(sum);
}

// Without the layout, which a cut off car doesn't show.
function paintDistance(a, b) {
  let sum = 0;
  for (let i = 0; i <= hues; i++) sum += (a[i] - b[i]) ** 2;
  return Math.sqrt(sum);
}

// 1 for the same mix of hues, 0 for none in common, whatever the paint amount.
function hueOverlap(a, b) {
  let shared = 0, sumA = 0, sumB = 0;
  for (let i = 1; i <= hues; i++) {
    shared += a[i] * b[i];
    sumA += a[i] ** 2;
    sumB += b[i] ** 2;
  }
  return shared / Math.sqrt(sumA * sumB);
}

const nearestPaint = (views, view) => views.reduce((best, v) => Math.min(best, paintDistance(v, view)), Infinity);
const nearest = (views, view) => views.reduce((best, v) => Math.min(best, distance(v, view)), Infinity);

function mainHue(view) {
  let best = 1;
  for (let i = 2; i <= hues; i++) if (view[i] > view[best]) best = i;
  return best;
}

// A look is { view, cutOff }. Infinity when either shows no paint.
export const lookDistance = (a, b) => a?.view && b?.view ? paintDistance(a.view, b.view) : Infinity;

// Whether two looks, taken moments apart, can't be the same car.
export function looksDiffer(a, b) {
  if (!a?.view || !b?.view) return false;
  return a.cutOff || b.cutOff ? paintDistance(a.view, b.view) > thresholds.changedPaint
    : distance(a.view, b.view) > thresholds.changed;
}

// paint is the index of the only saved profile matching a view's paint, or null.
export function createIdentity(isRarePaint = () => false) {
  const mine = [], others = [], votes = new Map();
  // Cut off views of the selected car, used until it has been seen whole.
  const provisional = [];
  // Cut off views of this car while it was tracked, and of cars beside it.
  const mineCut = [], othersCut = [];
  // Another car seen beside this one looks the same. Appearance can't tell
  // them apart, so only an unbroken track can.
  let twin = false;
  let learned = 0, beside = 0;

  function usualPaint() {
    const total = [...votes.values()].reduce((a, b) => a + b, 0);
    for (const [paint, count] of votes) if (count >= 0.7 * total) return paint;
    return null;
  }

  function paintLimit(view, paint) {
    const usual = usualPaint();
    if (usual === null || (paint !== null && paint !== usual)) return 0;
    if (isRarePaint(usual) && (paint === usual || mainHue(view) === mainHue(mine[0]))) {
      // With no other car seen yet, an unknown one could share the color.
      return others.length || othersCut.length ? thresholds.acceptRarePaint : 0.2;
    }
    return paint === usual ? thresholds.acceptPaint : 0;
  }

  function add(views, view) {
    if (nearest(views, view) < thresholds.novel) return;
    // The first view is the user's selection. Never evict it.
    if (views.length >= thresholds.views) views.splice(1, 1);
    views.push(view);
  }

  return {
    get ready() { return mine.length > 0 || provisional.length > 0; },
    // The saved profile that most views of this car matched.
    get paint() { return usualPaint(); },
    get complete() { return mine.length > 0; },
    learnCutOff(view) {
      if (view && !mine.length && nearest(provisional, view) <= nearest(others, view)) add(provisional, view);
    },
    learn(view, paint = null) {
      if (!view) return;
      // A tracked car changes gradually. Don't absorb another one if the
      // tracker has drifted onto it. The first views may cover only part of it.
      const own = nearest(mine, view);
      if (mine.length && (own > nearest(others, view) || (learned >= thresholds.settled && own > thresholds.sudden))) return;
      add(mine, view);
      learned++;
      if (paint !== null) votes.set(paint, (votes.get(paint) ?? 0) + 1);
    },
    // Set own to the selected car's view in the same sample. Two cars that only
    // look alike from different sides are not twins.
    learnOther(view, own = null) {
      if (!view) return;
      add(others, view);
      beside++;
      if ((own ? distance(own, view) : nearest(mine, view)) <= thresholds.twin) twin = true;
    },
    // A cut off neighbor still means that a car at the edge may not be this one.
    noticeCutOff(view) {
      if (!view) return;
      beside++;
      if (this.compare(view).verdict !== "mine") add(othersCut, view);
    },
    // How a tracked car looks where the image edge cuts it off.
    learnCut(view) {
      if (view && !["theirs", "foreign"].includes(this.compare(view).verdict)) add(mineCut, view);
    },
    // Judge a whole or cut off car by its paint alone. "blank" shows none, and
    // "foreign" has a color or an amount of paint that this car never has. Only a cut off one can be
    // "mine", since classify knows more about a whole one.
    compare(view, cutOff = true) {
      // The visible part of a cut off car can show less paint than any whole view.
      const known = !cutOff && mine.length ? mine : [...mine, ...mineCut, ...provisional];
      if (!view || !known.length) return { verdict: view ? null : "blank", own: Infinity, other: Infinity };
      const own = nearestPaint(known, view), other = Math.min(nearestPaint(others, view), nearestPaint(othersCut, view));
      let verdict = null;
      if (Math.max(...known.map((v) => hueOverlap(v, view))) < thresholds.hue) {
        verdict = 1 - view[0] ** 2 >= thresholds.paint ? "foreign" : "blank";
      } else if (own >= thresholds.foreign) {
        verdict = "foreign";
      } else if (other <= thresholds.near && own - other >= thresholds.gap) verdict = "theirs";
      else if (cutOff && own <= thresholds.near && other < Infinity && other - own >= thresholds.gap) verdict = "mine";
      return { verdict, own, other };
    },
    // The appearance of a cut off car proves nothing. "partial" means that no
    // other car has been seen that it could be confused with.
    classify(view, paint = null) {
      if (!view) return beside >= thresholds.company ? "unsure" : "partial";
      if (!mine.length) {
        const own = nearest(provisional, view), other = nearest(others, view);
        if (own <= thresholds.acceptKnown && other < Infinity && other - own >= thresholds.margin) return "same";
        return other <= thresholds.accept && own - other >= thresholds.margin ? "other" : "unsure";
      }
      if (twin) return "unsure";
      const own = nearest(mine, view), other = nearest(others, view);
      // The paint can match another car that was only ever seen cut off.
      const theirs = this.compare(view, false).verdict === "theirs";
      // A looser match is safe only after seeing the car it could be confused with.
      const known = others.some(o => nearest(mine, o) < thresholds.lookalike);
      if (!theirs && own <= (known ? thresholds.acceptKnown : thresholds.accept) && other - own >= thresholds.margin) return "same";
      if (!theirs && own <= paintLimit(view, paint) && other >= thresholds.clearer * own) return "same";
      if (other <= thresholds.accept && own - other >= thresholds.margin) return "other";
      return own > thresholds.reject && learned >= thresholds.settled ? "other" : "unsure";
    },
    // Which car a view fits better, without the certainty classify needs.
    // Only useful together with where the other cars are. "mine" needs a known
    // car that looks similar, or an unknown one could be the better fit.
    // "clear" means that no known car comes close.
    lean(view) {
      if (!view || twin || !mine.length || !others.length) return null;
      const own = nearest(mine, view), other = nearest(others, view);
      if (own <= thresholds.accept && other >= thresholds.obvious * own) return "clear";
      if (own <= thresholds.acceptKnown && own < other && other <= thresholds.similar) return "mine";
      return other <= thresholds.acceptPaint && own - other >= thresholds.apart ? "theirs" : null;
    },
    reset() {
      mine.length = others.length = provisional.length = learned = 0;
      mineCut.length = othersCut.length = 0;
      beside = 0;
      votes.clear();
      twin = false;
    },
  };
}
