import { estimateRoverContacts } from "./rover-contacts.js";

function overlap([x, y, right, bottom], [u, v, end, base]) {
  const shared = Math.max(0, Math.min(right, end) - Math.max(x, u)) *
    Math.max(0, Math.min(bottom, base) - Math.max(y, v));
  return shared / ((right - x) * (bottom - y) + (end - u) * (base - v) - shared);
}

function yellow(data, i) {
  const red = data[i], green = data[i + 1], blue = data[i + 2];
  return Math.min(red, green) - blue > 40 && Math.abs(red - green) < 0.3 * (red - blue);
}

// White glare can wash out the sides and roof. Require both a dark chassis
// and yellow paint, excluding the orange panels on the other parked cars.
function target({ data }) {
  let paint = 0, dark = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (yellow(data, i)) paint++;
    if (Math.max(data[i], data[i + 1], data[i + 2]) < 100) dark++;
  }
  return paint >= data.length / 4 * 0.025 && dark >= data.length / 4 * 0.08;
}

// This shell has a yellow nose and a black rear deck. Sample only the
// center of each axle so the yellow rims cannot determine the heading.
function hood({ width, height, data }, a, b, c, d) {
  let paint = 0;
  for (let i = 0; i < 16; i++) for (let j = 0; j < 16; j++) {
    const u = 0.3 + i * 0.025, v = j * 0.02;
    function coordinate(axis) {
      const near = a[axis] * (1 - u) + b[axis] * u;
      const far = d[axis] * (1 - u) + c[axis] * u;
      return Math.round(near * (1 - v) + far * v);
    }
    const x = coordinate("x"), y = coordinate("y");
    if (x >= 0 && y >= 0 && x < width && y < height && yellow(data, 4 * (y * width + x))) paint++;
  }
  return paint / 256;
}

// Only for recordings of the yellow Losi. Keep the first (highest ranked)
// overlapping detection. A second plausible target makes this frame ambiguous.
export function extractContacts(crops) {
  const matches = crops.filter(target);
  const first = matches[0];
  if (!first || matches.some(({ box }) => overlap(first.box, box) < 0.75)) {
    return { contacts: null, reason: first ? "Ambiguous target" : "No paint match" };
  }
  const { box, width, height } = first;
  const fit = estimateRoverContacts(first);
  if (!fit) return { box, contacts: null, reason: "No skeleton" };
  const [x, y, right, bottom] = box;
  const source = p => p && ({
    x: x + (p.x + 0.5) * (right - x) / width,
    y: y + (p.y + 0.5) * (bottom - y) / height,
  });
  const [a, b, c, d] = fit.wheels;
  const difference = hood(first, a, b, c, d) - hood(first, c, d, a, b);
  const front = Math.abs(difference) > 0.18 ? Number(difference < 0) : fit.front;
  return { box, contacts: fit.contacts.map(source), wheels: fit.wheels.map(source), front };
}

if (import.meta.main) {
  const { createInterface } = await import("node:readline");
  for await (const line of createInterface({ input: process.stdin })) {
    const { frame, crops } = JSON.parse(line);
    for (const crop of crops) crop.data = Buffer.from(crop.data, "base64");
    console.log(JSON.stringify({ frame, ...extractContacts(crops) }));
  }
}
