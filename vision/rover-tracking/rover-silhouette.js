// Both native segmenters return a 256 × 256 binary mask. Use the same crop the
// model saw, never the next video frame. Keep the model result on other surfaces.
const side = 256;
const size = side * side;

// Summed-area table for constant-time neighborhood tests on the mask grid.
function density(pixels) {
  const stride = side + 1;
  const sums = new Uint32Array(stride * stride);
  for (let y = 0; y < side; y++) {
    let sum = 0;
    for (let x = 0; x < side; x++) {
      sum += pixels[y * side + x];
      const index = (y + 1) * stride + x + 1;
      sums[index] = sums[index - stride] + sum;
    }
  }
  return (i, radius) => {
    const x = i % side, y = Math.floor(i / side);
    const left = Math.max(0, x - radius), right = Math.min(side, x + radius + 1);
    const top = Math.max(0, y - radius) * stride, bottom = Math.min(side, y + radius + 1) * stride;
    const count = sums[bottom + right] - sums[top + right] - sums[bottom + left] + sums[top + left];
    return count / ((2 * radius + 1) ** 2);
  };
}

function keepRegions(pixels, supported, keep) {
  const queue = new Int32Array(size);
  const seen = new Uint8Array(size);
  for (let seed = 0; seed < size; seed++) {
    if (seen[seed] || !pixels[seed]) continue;
    let count = 0, support = 0;
    function visit(i) {
      if (pixels[i] && !seen[i]) {
        seen[i] = 1;
        queue[count++] = i;
      }
    }
    visit(seed);
    for (let head = 0; head < count; head++) {
      const i = queue[head];
      if (supported(i)) support++;
      if (i % side > 0) visit(i - 1);
      if (i % side < side - 1) visit(i + 1);
      if (i >= side) visit(i - side);
      if (i < size - side) visit(i + side);
    }
    if (!keep(count, support)) {
      for (let i = 0; i < count; i++) pixels[queue[i]] = 0;
    }
  }
}

export function refineVideoMask(mask, image, prompt, crop) {
  if (image.width !== side || image.height !== side || !mask.includes(1)) return mask;
  const [left, top, right, bottom] = prompt.map((v) => Math.round(v * side));
  const area = (right - left) * (bottom - top);
  // The padded square can extend outside the video. Black padding is not a tire.
  const x0 = Math.max(0, Math.round(-crop.x * side / crop.width));
  const y0 = Math.max(0, Math.round(-crop.y * side / crop.height));
  const x1 = Math.min(side, Math.round((1 - crop.x) * side / crop.width));
  const y1 = Math.min(side, Math.round((1 - crop.y) * side / crop.height));
  const luma = new Uint8Array(size);
  const chroma = new Uint8Array(size);
  const histogram = new Uint32Array(256);
  const inside = new Uint8Array(size);
  const { data } = image;
  let surround = 0, smooth = 0, light = 0, selected = 0, overlap = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * side + x;
    const r = data[4 * i], g = data[4 * i + 1], b = data[4 * i + 2];
    const value = (r + 2 * g + b) >> 2;
    luma[i] = value;
    chroma[i] = Math.max(r, g, b) - Math.min(r, g, b);
    selected += mask[i];
    if (x >= left && x < right && y >= top && y < bottom) {
      inside[i] = 1;
      histogram[value]++;
      overlap += mask[i];
    } else if (x >= x0 + 2 && y >= y0 + 2) {
      light += value;
      surround++;
      const texture = Math.abs(value - luma[i - 2]) + Math.abs(value - luma[i - 2 * side]);
      if (value > 105 && chroma[i] < 48 && texture < 25) smooth++;
    }
  }
  if (surround < 200 || smooth < 0.7 * surround || !overlap) return mask;

  const backdrop = light / surround;
  // The darkest tenth of the prompt usually contains tire tread. Anchor the
  // cutoff there so a shadow on bright tile is not as dark as a tire.
  let low = 0, seen = 0;
  while (low < 255 && seen + histogram[low] < area * 0.10) seen += histogram[low++];
  const dark = Math.min(85, low + 0.16 * (backdrop - low));
  const white = Math.max(185, backdrop + 17);
  const core = new Uint8Array(size);
  const highlights = new Uint8Array(size);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * side + x;
    core[i] = luma[i] < dark || chroma[i] > 58;
    highlights[i] = luma[i] > white && chroma[i] < 19;
  }
  // Remove thin grout lines before using dark tires and paint as evidence.
  const darkDensity = density(core);
  let count = 0, agreement = 0;
  for (let i = 0; i < size; i++) {
    if (core[i] && darkDensity(i, 2) < 0.45) core[i] = 0;
    count += core[i];
    agreement += core[i] * mask[i];
  }
  if (count < area * 0.055 || count > area * 0.72) return mask;
  if (agreement < count * 0.15 && selected < area) return mask;

  // Preserve small bright pieces attached to the car, such as a rear wing.
  const nearby = density(core);
  const brightDensity = density(highlights);
  for (let i = 0; i < size; i++) {
    if (highlights[i] && brightDensity(i, 2) < 0.5) highlights[i] = 0;
  }
  keepRegions(highlights, (i) => nearby(i, 24) > 0.025 && (inside[i] || mask[i]),
    (areaPx, support) => areaPx > 0.002 * area && areaPx < 0.08 * area && support > 0.45 * areaPx);
  for (let i = 0; i < size; i++) core[i] |= highlights[i];

  // A floor-sized response gets less latitude than a silhouette inside the box.
  const contained = selected < 0.52 * area && overlap > 0.85 * selected;
  const model = density(mask), support = density(core);
  for (let i = 0; i < size; i++) {
    if (!mask[i] || core[i]) continue;
    const detail = chroma[i] > 30 || luma[i] > backdrop - 10 || luma[i] < dark + 10;
    const onBody = support(i, 4) > 0.30 || nearby(i, 20) > 0.28;
    const onModel = contained && nearby(i, 40) > 0.01 && (detail || model(i, 6) > 0.93);
    core[i] = onBody || onModel;
  }
  const fill = density(core);
  for (let i = 0; i < size; i++) if (fill(i, 8) > 0.83) core[i] = 1;
  const outline = density(core);
  const result = new Uint8Array(size);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = y * side + x;
    result[i] = outline(i, 2) > 0.45;
  }
  keepRegions(result, (i) => inside[i] || mask[i],
    (areaPx, support) => areaPx > 0.003 * area && support > 0.2 * areaPx);
  return result;
}
