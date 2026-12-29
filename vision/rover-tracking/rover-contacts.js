import { tireContact } from "./ground-pose.js";
import { estimateFront } from "./rover-heading.js";
import { estimateWheelPoints } from "./rover-wheels.js";

// Upright detector crop, around 160 px on the long side. The radius is a
// search window for tire edges, never evidence for a physical distance.
export function estimateRoverContacts(image) {
  const { data, width, height } = image;
  // Reject severely skewed quadrilaterals before ranking. A neighboring
  // car can put a stronger but unrelated rim inside the detector box.
  const points = estimateWheelPoints(image, 0.25);
  if (!points) return null;
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) {
    const r = data[4 * i], g = data[4 * i + 1], b = data[4 * i + 2];
    const paint = Math.min(r, g);
    mask[i] = r + 2 * g + b < 400 || paint - b > Math.max(28, 0.28 * paint);
  }
  const radius = Math.max(width, height) * 0.1;
  const region = { width, height, mask };
  const wheels = points.map(({ x, y }) =>
    tireCenter(region, x * width - 0.5, y * height - 0.5, radius));
  const contacts = wheels.map(({ x, y }) => tireContact(region, { x, y, radius }) ??
    tireContact(region, { x, y, radius: 0.75 * radius }));
  return { wheels, contacts, front: estimateFront(image, wheels) };
}

// An exposed painted hub can be near the outer edge of the tread. Recenter
// on foreground in a local disk, limiting the influence of the chassis.
function tireCenter({ width, height, mask }, x, y, radius) {
  const reach = Math.ceil(radius * 1.25);
  let count = 0, sumX = 0, sumY = 0;
  for (let j = Math.max(0, Math.round(y) - reach); j <= Math.min(height - 1, y + reach); j++) {
    for (let i = Math.max(0, Math.round(x) - reach); i <= Math.min(width - 1, x + reach); i++) {
      if (!mask[j * width + i] || (i - x) ** 2 + (j - y) ** 2 > reach ** 2) continue;
      count++;
      sumX += i;
      sumY += j;
    }
  }
  return count ? { x: sumX / count, y: sumY / count } : { x, y };
}
