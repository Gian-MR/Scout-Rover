// The inputs are a square, padded detector crop and its aligned binary mask.
// Store aggregate colors and a coarse silhouette only, never reference pixels.
const grid = 8;
const colors = 16;
const maxViews = 8;
const differentView = 0.055;

export const losiName = "Losi 8IGHT-T 2.0";

export const vorzaName = "HPI Vorza";
export const hpiName = "HPI Firestorm";

function paintBin(r, g, b) {
  const peak = Math.max(r, g, b);
  const range = peak - Math.min(r, g, b);
  if (range < Math.max(30, 0.24 * peak)) return peak >> 6;
  const hue = peak === r ? (g - b) / range : peak === g ? 2 + (b - r) / range : 4 + (r - g) / range;
  return 4 + (Math.round(hue * 2) + 12) % 12;
}

function paintHue(profile) {
  if (profile.name === losiName) return 6;
  if (profile.name === vorzaName || profile.name === hpiName) return 5;
  const totals = Array(colors).fill(0);
  for (const view of profile.views) for (let i = 4; i < colors; i++) totals[i] += view[i];
  const peak = Math.max(...totals);
  return peak > 0 ? totals.indexOf(peak) : null;
}

// Whether a saved profile is the only one with its paint color.
export function hasUniquePaint(profiles, index) {
  const hue = profiles[index] ? paintHue(profiles[index]) : null;
  // A profile without a known color could share it.
  return hue !== null && profiles.every((profile, i) =>
    !profile || i === index || ![hue, null].includes(paintHue(profile)));
}

// Compare the dominant paint hue against saved masked views. Neutral floor
// pixels don't vote. Require dark tires/chassis and a unique paint match.
export function matchRoverPaint(profiles, data) {
  const bins = Array(colors).fill(0);
  const size = data.length / 4;
  const edge = Math.sqrt(size);
  let orange = 0, x = 0, y = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (Math.max(r, g, b) < 80) bins[0]++;
    else if (r - b > 55 && g - b > 0.07 * (r - b) && g - b < 0.68 * (r - b)) {
      // Orange shifts across the red/orange bin boundary in shadow.
      orange++;
      x += (i / 4) % edge + 0.5 - edge / 2;
      y += Math.floor(i / 4 / edge) + 0.5 - edge / 2;
    } else if (Math.max(r, g, b) - Math.min(r, g, b) >= 55) bins[paintBin(r, g, b)]++;
  }
  bins[5] += orange;
  // The Vorza has broad orange panels and a painted wing. The HPI has
  // smaller markings toward one end. Normalize by dark chassis area to
  // reduce sensitivity to floor padding and use rotation-independent offset.
  const coverage = orange / bins[0];
  const offset = Math.hypot(x, y) / (orange * edge);
  const sparse = coverage >= 0.035 && coverage <= 0.105 && offset >= 0.08;
  const [peak, second] = bins.slice(4).sort((a, b) => b - a);
  // Oblique views include more floor. For orange shells, use the chassis
  // ratio above as corroboration instead of requiring 4% of the whole box.
  const broad = coverage >= 0.12;
  const orangeShell = peak === bins[5] && (sparse || broad);
  const minimum = orangeShell ? (sparse ? 0.014 : 0.025) : 0.04;
  if (!peak || bins[0] < size * 0.08 || peak < size * minimum ||
      peak < second * (orangeShell ? 1.2 : 1.3) ||
      peak < bins.slice(4).reduce((a, b) => a + b, 0) * 0.4) return null;
  const hue = bins.indexOf(peak, 4);
  const matches = [];
  profiles.forEach((profile, index) => {
    if (!profile) return;
    const preset = profile.name === losiName || profile.name === vorzaName || profile.name === hpiName;
    const saved = !preset && profile.views.some(view =>
      view[hue] >= 0.06 && view[hue] === Math.max(...view.slice(4, colors)));
    if (saved || (profile.name === losiName && hue === 6) ||
        (profile.name === vorzaName && hue === 5 && broad) ||
        (profile.name === hpiName && hue === 5 && sparse)) matches.push(index);
  });
  return matches.length === 1 ? matches[0] : null;
}

export function describeVehicle({ data, width, height }, mask, box) {
  if (width < 32 || height < 32 || mask.length !== width * height || data.length !== mask.length * 4 ||
    box.x <= 0.01 || box.y <= 0.01 || box.x + box.width >= 0.99 || box.y + box.height >= 0.99) return null;
  const bins = Array(colors + grid * grid).fill(0);
  let area = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] !== 1) continue;
    const x = i % width, y = Math.floor(i / width);
    if (x <= 1 || x >= width - 2 || y <= 1 || y >= height - 2) return null;
    const r = data[4 * i], g = data[4 * i + 1], b = data[4 * i + 2];
    bins[paintBin(r, g, b)]++;
    bins[colors + Math.floor(y * grid / height) * grid + Math.floor(x * grid / width)]++;
    area++;
  }
  if (area < mask.length * 0.09 || area > mask.length * 0.70) return null;
  return bins.map((n, i) => n / (i < colors ? area : mask.length));
}

function distance(a, b) {
  let paint = 0, shape = 0;
  for (let i = 0; i < a.length; i++) {
    if (i < colors) paint += (Math.sqrt(a[i]) - Math.sqrt(b[i])) ** 2;
    else shape += Math.abs(a[i] - b[i]);
  }
  // Hellinger distance preserves small patches of shell color against a
  // mostly neutral chassis. Viewpoint has a stronger effect on silhouette.
  return Math.sqrt(paint / 2) + 0.25 * shape;
}

export const measurements = {
  track: "Front track (m)", rearTrack: "Rear track (m)", wheelbase: "Wheelbase (m)",
  length: "Total length (m)", width: "Total width (m)", height: "Total height (m)",
  tireWidth: "Tire width (m)", groundClearance: "Ground clearance (m)",
  wheelRadius: "Wheel radius (m)", uncertainty: "Tolerance (m)", clearance: "Clearance (m)",
  steering: "Steering limit (°)", acceleration: "Acceleration (m/s²)", braking: "Braking (m/s²)",
};

export function vehicleProfile({ name, views = [], ...values }) {
  if (typeof name !== "string" || !name.trim() || name.length > 40) throw new Error("Enter a name up to 40 characters.");
  if (!Array.isArray(views) || views.length > maxViews || views.some((v) =>
    !Array.isArray(v) || v.length !== colors + grid * grid || v.some((n) => !Number.isFinite(n) || n < 0 || n > 1))) {
    throw new Error("Invalid reference views.");
  }
  const profile = { name: name.trim(), views };
  for (const [key, label] of Object.entries(measurements)) {
    const raw = values[key];
    if (raw == null || raw === "") continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0 || (key === "steering" && n >= 90)) {
      throw new Error(`Check ${label.toLowerCase()}.`);
    }
    profile[key] = n;
  }
  if (profile.wheelbase > profile.length || profile.track > profile.width || profile.rearTrack > profile.width) {
    throw new Error("Check the axle measurements against the body dimensions.");
  }
  return profile;
}

export function addReference(profile, view) {
  if (!view) throw new Error("Wait for a full masked view.");
  if (profile.views.length >= maxViews) throw new Error("All eight views saved.");
  if (profile.views.some((sample) => distance(view, sample) < differentView)) {
    throw new Error("Try a different viewing angle.");
  }
  return vehicleProfile({ ...profile, views: [...profile.views, view] });
}

export function createProfileMatcher() {
  let first = null, confirmed = null;
  function reset() {
    first = confirmed = null;
    return null;
  }
  return {
    reset,
    update(profiles, view) {
      if (!view) return reset();
      const scores = [];
      profiles.forEach((profile, index) => {
        if (!profile?.views.length) return;
        const distances = profile.views.map((reference) => distance(view, reference));
        const best = Math.min(...distances);
        scores.push({ index, best, reference: distances.indexOf(best) });
      });
      const [winner, other] = scores.sort((a, b) => a.best - b.best);
      if (!winner || profiles[winner.index].views.length < 2) return reset();
      // Lighting shifts the dark portion of the histogram. Require a well
      // separated, multi-view alternative before allowing that extra distance.
      const margin = other ? other.best - winner.best : null;
      const limit = other && profiles[other.index].views.length >= 2 && margin >= 0.18 ? 0.16 : 0.12;
      if (winner.best > limit || (other && margin < 0.05)) return reset();
      if (first?.index !== winner.index) {
        first = { ...winner, view };
        confirmed = null;
      } else if (first.reference !== winner.reference && distance(first.view, view) >= differentView) {
        confirmed = winner.index;
      }
      return confirmed;
    },
  };
}
