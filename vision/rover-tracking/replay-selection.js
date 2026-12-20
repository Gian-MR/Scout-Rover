import { followsBox } from "./rover-association.js";

// A compact color histogram tolerates changes in orientation and scale. Sample
// inside the detection to reduce the influence of the surrounding floor.
function appearance({ width, height, data }, box) {
  const bins = new Uint16Array(10);
  for (let y = 0; y < 20; y++) {
    const row = Math.floor((box.y + box.height * (0.12 + y * 0.04)) * height);
    for (let x = 0; x < 20; x++) {
      const col = Math.floor((box.x + box.width * (0.12 + x * 0.04)) * width);
      const i = 4 * (row * width + col);
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const peak = Math.max(r, g, b);
      const range = peak - Math.min(r, g, b);
      if (range < 36 || range < peak * 0.25) {
        bins[peak >> 6]++;
      } else {
        const hue = peak === r ? (g - b) / range : peak === g ? 2 + (b - r) / range : 4 + (r - g) / range;
        bins[4 + (Math.round(hue) + 6) % 6]++;
      }
    }
  }
  return bins;
}

function similarity(a, b) {
  let shared = 0;
  for (let i = 0; i < a.length; i++) {
    // Don't let shared dark tires and a neutral floor hide a missing paint color.
    if (i >= 4 && a[i] >= 20 && b[i] < a[i] * 0.15) return 0;
    shared += Math.min(a[i], b[i]);
  }
  return shared / 400;
}

// Only store measured boxes and small signatures, never decoded video frames.
// Times are media milliseconds. Keep one sample per 100 ms, up to five minutes.
export function createReplaySelection(image, box, time) {
  const history = new Map();
  let latest;
  function remember(image, box, time) {
    latest = appearance(image, box);
    const key = Math.round(time / 100);
    history.set(key, { time, box, colors: latest });
    if (history.size > 3000) history.delete(history.keys().next().value);
  }
  remember(image, box, time);
  const anchor = latest;

  function nearby(time) {
    const key = Math.round(time / 100);
    let best;
    for (let i = key - 2; i <= key + 2; i++) {
      const entry = history.get(i);
      if (entry && Math.abs(time - entry.time) < (best ? Math.abs(time - best.time) : 200)) best = entry;
    }
    return best;
  }

  return {
    remember,
    nearby,
    match(image, boxes, time) {
      const known = nearby(time);
      const matches = boxes.filter((candidate) => {
        const colors = appearance(image, candidate);
        if (known) return followsBox(candidate, known.box) && similarity(known.colors, colors) >= 0.45;
        const score = Math.max(similarity(anchor, colors), similarity(latest, colors));
        return candidate.confidence >= 0.45 ? score >= 0.6 : score >= 0.8;
      });
      return matches.length === 1 ? matches[0] : null;
    },
  };
}
