// Look at both ends in the same coordinate system. One axle spans 40 cells,
// its center is (40, 27), and positive row offsets point away from the car.
// A raised wing can project back across its own axle in a low rear view.
const unit = 40, stride = 81, rows = 66, middle = 40, axle = 27;
const contrast = (value) => Math.max(-1, Math.min(1, value / 70));

function sampleEnd({ data, width, height }, a, b, c, d) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
  const outward = Math.sign(dy * (c.x + d.x - 2 * cx) - dx * (c.y + d.y - 2 * cy));
  const grid = new Int16Array(stride * rows);
  for (let j = 0; j < rows; j++) {
    const v = (j - axle) * outward / unit;
    for (let i = 0; i < stride; i++) {
      const u = (i - middle) / unit;
      const x = Math.floor(cx + u * dx - v * dy);
      const y = Math.floor(cy + u * dy + v * dx);
      const k = 4 * (y * width + x);
      // Never interpret the edge of a clipped crop as a panel.
      grid[j * stride + i] = x >= 0 && y >= 0 && x < width && y < height && data[k + 3]
        ? (data[k] + 2 * data[k + 1] + data[k + 2]) >> 2 : -1;
    }
  }
  return grid;
}

// Prefix sums let us test many candidate parallel edges on the same scanline.
// Signed gradients allow light or dark panels and penalize broken edges.
function edgeSums(grid, tilt, sums) {
  for (let row = 0; row < grid.length; row += stride) {
    let sum = 0;
    for (let x = 0; x < stride; x++) {
      const k = row + x + stride * Math.round(tilt * (x - middle));
      const a = grid[k - stride], b = grid[k + stride];
      if (a >= 0 && b >= 0) sum += contrast(b - a);
      sums[row + x] = sum;
    }
  }
}

function tipSupport(grid, start, depth) {
  let sum = 0;
  for (let i = 1; i < depth; i++) {
    const k = start + i * stride;
    const a = grid[k - 2], b = grid[k + 2];
    if (a >= 0 && b >= 0) sum += Math.abs(contrast(b - a));
  }
  return sum / (depth - 1);
}

// When the panel and floor have similar brightness, look for a second
// change in contrast past the axle (e.g. a bracket and then a wing).
// A soft shadow normally changes in just one direction.
function overhangDetail(grid, center) {
  let sum = 0;
  for (let x = center - 10; x <= center + 10; x++) {
    let rise = 0, fall = 0;
    for (let y = axle + 9; y <= axle + 24; y++) {
      const k = y * stride + x;
      const a = grid[k - stride], b = grid[k + stride];
      if (a < 0 || b < 0) continue;
      rise = Math.max(rise, b - a);
      fall = Math.max(fall, a - b);
    }
    sum += Math.min(1, Math.min(rise, fall) / 45);
  }
  return sum / 21;
}

function wingScore(grid) {
  const sums = new Float32Array(grid.length);
  const span = 24; // central 60% of an axle, allowing for foreshortening
  let best = 0;
  for (const tilt of [0, -0.1, 0.1, -0.2, 0.2]) {
    edgeSums(grid, tilt, sums);
    for (let offset = -20; offset <= 20; offset += 2) {
      const left = middle + offset - span / 2, right = left + span;
      // Reject support from long lines continuing beyond both wing tips.
      const spill = (row) => Math.abs(sums[row + left] - sums[row + left - 6]) +
        Math.abs(sums[row + right + 6] - sums[row + right]);
      const tip = (x) => x + stride * Math.round(tilt * (x - middle));
      for (let j = axle - 16; j <= axle + 19; j++) {
        const row = j * stride;
        const inner = (sums[row + right] - sums[row + left]) / span;
        if (Math.abs(inner) < 0.2) continue;
        for (let depth = 3; depth <= 12; depth++) {
          const end = row + depth * stride;
          const outer = (sums[end + left] - sums[end + right]) / span;
          if (inner * outer < 0.1) continue;
          const overhang = (j + depth / 2 - axle + tilt * offset) / unit;
          if (overhang > 0.18 && Math.abs(offset) > 12) continue;
          // A thick centered patch inside the wheelbase is usually the hood.
          // An edge-on wing there should be thin and have distinct tips.
          if (overhang < 0 && depth > 6 && Math.abs(offset) < 12) continue;
          const edges = Math.abs(inner + outer) / 2;
          const tips = (tipSupport(grid, row + tip(left), depth) + tipSupport(grid, row + tip(right), depth)) / 2;
          const continuation = (spill(row) + spill(end)) / 24;
          if (tips < (overhang < 0.12 ? 0.5 : 0.15) || continuation > 0.65) continue;
          const extension = Math.min(1, Math.max(0, (overhang - 0.12) / 0.24));
          // Prefer a bounded panel over the thin suspension across the axle.
          const score = edges + 0.24 * tips + 0.34 * extension - 0.26 * continuation
            - 0.08 * Math.abs(offset) / 20 - 0.35 * Math.max(0, 0.5 - tips);
          best = Math.max(best, score);
        }
      }
    }
  }
  // Textured flooring contributes on both sides as well as in the center.
  const background = (overhangDetail(grid, middle - 29) + overhangDetail(grid, middle + 29)) / 2;
  const detail = overhangDetail(grid, middle);
  return best + 0.25 * Math.max(0, detail - Math.max(0.5, background + 0.1));
}

// The input points are crop pixels. Axle 0 joins points 0 and 1, axle 1
// joins points 2 and 3. Scores are comparative evidence, not probabilities.
export function estimateFront(image, [a, b, c, d]) {
  const length = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  const first = length(a, b), second = length(c, d);
  if (Math.min(first, second) < Math.max(20, 0.55 * Math.max(first, second))) return null;
  const left = wingScore(sampleEnd(image, a, b, c, d));
  const right = wingScore(sampleEnd(image, c, d, a, b));
  if (Math.max(left, right) < 0.75 || Math.abs(left - right) < 0.1) return null;
  return left > right ? 1 : 0;
}

export function createWingDetector() {
  const crop = document.createElement("canvas");
  const ctx = crop.getContext("2d", { willReadFrequently: true });
  return (frame, box, points) => {
    const x = Math.floor((box.x - 0.18 * box.width) * frame.width);
    const y = Math.floor((box.y - 0.18 * box.height) * frame.height);
    const width = Math.ceil(1.36 * box.width * frame.width);
    const height = Math.ceil(1.36 * box.height * frame.height);
    const scale = Math.min(1, 224 / Math.max(width, height));
    crop.width = Math.round(width * scale);
    crop.height = Math.round(height * scale);
    ctx.drawImage(frame, x, y, width, height, 0, 0, crop.width, crop.height);
    return estimateFront(ctx.getImageData(0, 0, crop.width, crop.height), points.map((p) => ({
      x: (p.x * frame.width - x) * crop.width / width,
      y: (p.y * frame.height - y) * crop.height / height,
    })));
  };
}

// Subtract axle centers so camera translation and reversing cancel. Always
// compare directions in image pixels, including for portrait recordings.
function axis([a, b, c, d], frame) {
  const x = (a.x + b.x - c.x - d.x) * frame.width;
  const y = (a.y + b.y - c.y - d.y) * frame.height;
  const length = Math.hypot(x, y);
  return { x: x / length, y: y / length };
}

// Different sampling scales can move thin wing edges across a pixel. They
// are corroboration within a still image, never independent video evidence.
export function agreeStillFront(points, fits, frame) {
  if (!points) return null;
  const original = axis(points, frame);
  let votes = 0, front = null;
  for (const fit of fits) {
    if (!fit.points || fit.front == null) continue;
    const candidate = axis(fit.points, frame);
    const dot = original.x * candidate.x + original.y * candidate.y;
    if (!(Math.abs(dot) >= Math.cos(Math.PI / 12))) continue;
    const end = dot < 0 ? 1 - fit.front : fit.front;
    if (front !== null && end !== front) return null;
    front = end;
    votes++;
  }
  return votes >= 2 ? front : null;
}

function matchingEnd(a, b) {
  const dot = a.x * b.x + a.y * b.y;
  return Math.abs(dot) >= 0.7 ? Number(dot < 0) : null;
}

// The smoother cyclically reorders wheel points. A temporary change of
// axle pairing must never put the arrow across the car.
export function alignHeading(heading, raw, displayed, frame) {
  if (!heading || raw === displayed) return heading;
  if (!displayed) return null;
  const swap = matchingEnd(axis(raw, frame), axis(displayed, frame));
  if (swap === null) return null;
  if (!swap) return heading;
  const flip = (end) => end === null ? null : 1 - end;
  return { ...heading, front: flip(heading.front), measured: flip(heading.measured) };
}

export function createHeadingTracker() {
  let previous = null;
  function expire(now) {
    if (!previous || (now >= previous.time && now - previous.time <= 500)) return false;
    previous = null;
    return true;
  }
  return {
    expire,
    reset() { previous = null; },
    update(points, frame, measured, now) {
      // Stills and unlocked previews have no persistent car identity.
      if (now == null) {
        previous = null;
        return measured === null ? null : { front: measured, measured, source: "wing" };
      }
      expire(now);
      if (!points) return null;
      const direction = axis(points, frame);
      const expected = previous && matchingEnd(previous, direction);
      if (expected === null) previous = null;
      if (measured === null && !previous?.confirmed) return null;

      // Two independent observations initialize or correct the heading.
      // A disagreement hides the arrow until another sample confirms it.
      const front = measured ?? expected;
      const sign = front === 0 ? 1 : -1;
      const confirmed = previous !== null && front === expected && (previous.confirmed || now > previous.time);
      previous = {
        x: sign * direction.x, y: sign * direction.y,
        time: measured === null ? previous.time : now, confirmed,
      };
      return {
        measured, front: confirmed ? front : null,
        source: !confirmed ? "unknown" : measured === null ? "memory" : "wing",
      };
    },
  };
}
