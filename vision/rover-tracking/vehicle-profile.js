// The inputs are a square, padded detector crop and its aligned binary mask.
// Store aggregate colors and a coarse silhouette only, never reference pixels.
const grid = 8;
const colors = 16;
const maxViews = 8;
const differentView = 0.055;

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
    const peak = Math.max(r, g, b);
    const range = peak - Math.min(r, g, b);
    if (range < Math.max(30, 0.24 * peak)) bins[peak >> 6]++;
    else {
      const hue = peak === r ? (g - b) / range : peak === g ? 2 + (b - r) / range : 4 + (r - g) / range;
      bins[4 + (Math.round(hue * 2) + 12) % 12]++;
    }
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

export const losiName = "Losi 8IGHT-T 2.0";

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
