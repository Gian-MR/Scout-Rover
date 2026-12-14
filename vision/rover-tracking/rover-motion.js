// Work on a small, aspect-preserving video thumbnail. Coordinates outside this
// module are always fractions of the original image, including portrait video.
function pixelGrid({ width, height }, box, count, inset, edgeInset = 0) {
  const axis = (start, length, size) => {
    // Leave room for motion out of the image. A patch ending at the last
    // column would otherwise reject any displacement toward that edge.
    const margin = Math.min(0.08, edgeInset * length);
    const first = Math.max(margin, start + inset * length);
    const last = Math.min(1 - margin, start + (1 - inset) * length);
    return Array.from({ length: count }, (_, i) => {
      const fraction = first + (i + 0.5) * (last - first) / count;
      return Math.min(size - 1, Math.max(0, Math.floor(fraction * size)));
    });
  };
  const columns = axis(box.x, box.width, width);
  const rows = axis(box.y, box.height, height);
  const offsets = new Int32Array(count * count);
  let index = 0;
  for (const row of rows) for (const col of columns) offsets[index++] = 4 * (row * width + col);
  return { offsets, left: columns[0], right: columns.at(-1), top: rows[0], bottom: rows.at(-1) };
}

const luma = (data, i) => (data[i] + 2 * data[i + 1] + data[i + 2]) >> 2;

export function estimateTranslation(previous, current, box) {
  const { width, height, data } = current;
  if (width !== previous.width || height !== previous.height) return null;
  const w = box.width * width, h = box.height * height;
  if (Math.min(w, h) < 10) return null;

  // Compare the interior, giving the visible car more weight than the floor
  // around it. Search coarsely, then refine the best displacement to a pixel.
  const { offsets, left, right, top, bottom } = pixelGrid(previous, box, 16, 0.08, 0.24);
  const template = new Uint8Array(offsets.length);
  let sum = 0, squares = 0;
  for (let i = 0; i < offsets.length; i++) {
    const value = luma(previous.data, offsets[i]);
    template[i] = value;
    sum += value;
    squares += value * value;
  }
  const contrast = Math.sqrt(squares / offsets.length - (sum / offsets.length) ** 2);
  if (contrast < 16) return null;

  let best = Math.min(38, contrast * 0.58) * offsets.length;
  let dx = 0, dy = 0, found = false;
  function check(x, y) {
    if (x + left < 0 || x + right >= width || y + top < 0 || y + bottom >= height) return;
    const shift = (x + y * width) * 4;
    let error = 0;
    for (let i = 0; i < offsets.length; i++) {
      error += Math.abs(template[i] - luma(data, offsets[i] + shift));
      if (error >= best) return;
    }
    found = true;
    best = error;
    dx = x;
    dy = y;
  }

  check(0, 0);
  const step = Math.min(4, Math.max(1, Math.round(Math.min(w, h) / 18)));
  const radius = Math.min(40, Math.ceil(Math.max(w, h) * 0.5));
  const limit = Math.ceil(radius / step) * step;
  for (let y = -limit; y <= limit; y += step) {
    for (let x = -limit; x <= limit; x += step) check(x, y);
  }
  if (!found) return null;
  const cx = dx, cy = dy;
  for (let y = cy - step + 1; y < cy + step; y++) {
    for (let x = cx - step + 1; x < cx + step; x++) check(x, y);
  }
  // A mostly occluded target can score a small absolute error against a
  // featureless floor. Require the contrast pattern to survive as well.
  const shift = (dx + dy * width) * 4;
  let mean = 0, energy = 0, correlation = 0;
  for (let i = 0; i < offsets.length; i++) {
    const value = luma(data, offsets[i] + shift);
    mean += value;
    energy += value * value;
    correlation += value * template[i];
  }
  const count = offsets.length;
  const deviation = Math.sqrt(energy / count - (mean / count) ** 2);
  if (deviation < 16 || correlation / count - sum * mean / (count * count) < 0.65 * contrast * deviation) return null;
  return { x: dx / width, y: dy / height };
}

// Compare coarse patches so the test tolerates blur and small differences in
// how much of a returning car was clipped. Uniform backgrounds are not a match.
function appearance(frame, box) {
  const { offsets } = pixelGrid(frame, box, 16, 0);
  const cells = new Float32Array(4 * 4 * 3);
  for (let i = 0; i < offsets.length; i++) {
    const start = 3 * (Math.floor(i / 64) * 4 + Math.floor((i % 16) / 4));
    for (let c = 0; c < 3; c++) cells[start + c] += frame.data[offsets[i] + c] / 16;
  }
  return cells;
}

export function resemblesRover(previous, box, current, candidate) {
  const a = appearance(previous, box);
  const b = appearance(current, candidate);
  if (Math.max(...a) - Math.min(...a) < 60 || Math.max(...b) - Math.min(...b) < 60) return false;
  let error = 0;
  for (let i = 0; i < a.length; i++) error += Math.abs(a[i] - b[i]);
  return error / a.length < 45;
}

// Positions share an origin only while every intervening pair of frames matched.
// Each detector or mask request keeps its own immutable capture position.
export function motionBetween(from, to) {
  if (!from || !to || from.origin !== to.origin) return null;
  return { x: to.x - from.x, y: to.y - from.y };
}

// Bridge a missed wheel fit only while all four tire patches independently
// follow the car. Always start from a measured skeleton, never a projection.
export function trackWheelPoints(reference, sample, box, measured) {
  if (!reference || sample.time <= reference.time || sample.time - reference.time > 200) return null;
  const shift = motionBetween(reference.position, sample.position);
  if (!shift) return null;
  const before = reference.position.image, after = sample.position.image;
  const { width, height } = after;
  const size = Math.max(box.width * width, box.height * height);
  const distance = (x, y) => Math.hypot(x * width, y * height);
  // A normal fit takes precedence. Only investigate an abrupt jump, such
  // as a wheel switching to a dark object outside the chassis.
  if (measured && reference.points.every((p) => measured.some((q) =>
    distance(q.x - p.x - shift.x, q.y - p.y - shift.y) < 0.18 * size))) return null;

  const radius = Math.max(6, 0.15 * size);
  const tracked = [];
  for (const point of reference.points) {
    const delta = estimateTranslation(before, after, {
      x: point.x - radius / width, y: point.y - radius / height,
      width: 2 * radius / width, height: 2 * radius / height,
    });
    if (!delta || distance(delta.x - shift.x, delta.y - shift.y) > 0.08 * size) return null;
    const x = point.x + delta.x, y = point.y + delta.y;
    if (x < box.x || x > box.x + box.width || y < box.y || y > box.y + box.height) return null;
    tracked.push({ x, y });
  }
  return tracked;
}

// Only the part inside the image can be compared to a detection. For a live
// box, keep a clipped end on the border until YOLO measures that end again.
// A captured mask, in contrast, can only contain pixels that were visible.
export function projectBox(box, motion, keepClippedEdge = false) {
  const clamp = (value) => Math.max(0, Math.min(1, value));
  function project(start, length, shift) {
    const near = keepClippedEdge && start < 0.005 ? 0 : clamp(start + shift);
    const far = keepClippedEdge && start + length > 0.995 ? 1 : clamp(start + length + shift);
    return [near, far - near];
  }
  const [x, width] = project(box.x, box.width, motion.x);
  const [y, height] = project(box.y, box.height, motion.y);
  return { ...box, x, y, width, height };
}

// Fit the original crop directly to the current frame. Refining from the
// measured translation avoids compounding rotation and scale errors over time.
export function registerSilhouette(previous, current, box, initial) {
  const { width, height, data } = current;
  const { offsets } = pixelGrid(previous, box, 16, 0.04);
  const cx = (box.x + box.width / 2) * width - 0.5;
  const cy = (box.y + box.height / 2) * height - 0.5;
  const xs = new Float32Array(offsets.length);
  const ys = new Float32Array(offsets.length);
  const values = new Uint8Array(offsets.length);
  for (let i = 0; i < offsets.length; i++) {
    const index = offsets[i] / 4;
    xs[i] = index % width - cx;
    ys[i] = Math.floor(index / width) - cy;
    values[i] = luma(previous.data, offsets[i]);
  }

  let best = Infinity, dx = initial.x * width, dy = initial.y * height, angle = 0, scale = 1;
  function check(x, y, rotation, zoom) {
    const cos = Math.cos(rotation) * zoom, sin = Math.sin(rotation) * zoom;
    let cost = 0;
    for (let i = 0; i < values.length; i++) {
      const u = Math.round(cx + x + xs[i] * cos - ys[i] * sin);
      const v = Math.round(cy + y + xs[i] * sin + ys[i] * cos);
      cost += u < 0 || v < 0 || u >= width || v >= height
        ? 48 : Math.min(100, Math.abs(values[i] - luma(data, 4 * (u + v * width))));
      if (cost >= best) return;
    }
    best = cost;
    dx = x;
    dy = y;
    angle = rotation;
    scale = zoom;
  }

  check(dx, dy, angle, scale);
  const original = best;
  const step = Math.min(5, Math.max(1, Math.min(box.width * width, box.height * height) * 0.07));
  for (const factor of [1, 0.5, 0.25, 0.125]) {
    if (best < 3 * values.length) break;
    const startX = dx, startY = dy;
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) {
      check(startX + x * step * factor, startY + y * step * factor, angle, scale);
    }
    const a = angle, s = scale;
    for (let turn = -1; turn <= 1; turn++) for (let zoom = -1; zoom <= 1; zoom++) {
      check(dx, dy, a + turn * 0.18 * factor, s + zoom * 0.08 * factor);
    }
  }
  if (best >= 0.92 * original) return initial;
  return { x: dx / width, y: dy / height, angle, scale };
}

export function createRoverMotion() {
  let latest = null;
  let reference = null;
  return {
    reset() { latest = reference = null; },
    get position() { return latest?.position ?? null; },
    capture(image, focus, now) {
      const previous = latest?.position;
      const shift = previous && focus && now - latest.time < 200
        ? estimateTranslation(previous.image, image, focus) : null;
      const position = shift
        ? { origin: previous.origin, x: previous.x + shift.x, y: previous.y + shift.y }
        : { origin: Symbol(), x: 0, y: 0 };
      latest = { position: { ...position, image }, time: now };
      return latest;
    },
    confirm(sample, box) {
      reference = { ...sample, box };
    },
    evidence(sample) {
      if (!reference || !sample) return {};
      const { box, position } = reference;
      const shift = motionBetween(position, sample.position);
      return {
        tracked: shift && {
          x: box.x + shift.x, y: box.y + shift.y, width: box.width, height: box.height,
        },
        resembles: (candidate) => resemblesRover(position.image, box, sample.position.image, candidate),
      };
    },
  };
}
