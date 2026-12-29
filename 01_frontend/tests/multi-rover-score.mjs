// Reviewed boxes are [x, y, width, height] fractions of the image at 10 Hz.
export function boxAt(truth, car, t) {
  const keys = truth.cars[car];
  const after = keys.findIndex(([time]) => time >= t - 1e-6);
  if (after < 0) return keys.at(-1)[1];
  if (!after) return keys[0][1];
  const [from, a] = keys[after - 1], [to, b] = keys[after];
  if (!a || !b) return t - from < to - t ? a : b;
  return a.map((v, i) => v + (b[i] - v) * (t - from) / (to - from));
}

export function overlap(a, b) {
  const w = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const h = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  return w * h / (a[2] * a[3] + b[2] * b[3] - w * h);
}

// The detector pads its boxes. Judge whether a box is on the right car, and
// report how tightly it fits separately.
export function verdict(box, target, others) {
  if (!box) return "none";
  const iou = target ? overlap(box, target) : 0;
  const other = Math.max(0, ...others.map((o) => overlap(box, o)));
  if (other > 0.3 && other > iou) return "swap";
  return iou >= 0.3 && [0, 1].every((i) =>
    Math.abs(box[i] + box[i + 2] / 2 - target[i] - target[i + 2] / 2) < 0.4 * target[i + 2]) ? "ok" : "off";
}

export function onCar(truth, car, t, box) {
  const others = Object.keys(truth.cars).filter((other) => other !== car).map((other) => boxAt(truth, other, t)).filter(Boolean);
  return verdict(box && [box.x, box.y, box.width, box.height], boxAt(truth, car, t), others);
}
