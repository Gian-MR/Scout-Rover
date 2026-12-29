const sampleEdge = 160;

export function createWheelEstimator() {
  const crop = document.createElement("canvas");
  const context = crop.getContext("2d", { willReadFrequently: true });

  return (frame, box) => {
    const width = box.width * frame.width;
    const height = box.height * frame.height;
    if (Math.min(width, height) < 36) return null;
    function measure(edge) {
      const scale = Math.min(1, edge / Math.max(width, height));
      crop.width = Math.round(width * scale);
      crop.height = Math.round(height * scale);
      context.drawImage(
        frame, box.x * frame.width, box.y * frame.height, width, height,
        0, 0, crop.width, crop.height,
      );
      return estimateWheelPoints(context.getImageData(0, 0, crop.width, crop.height));
    }
    let points = measure(sampleEdge);
    // Thick suspension links sometimes merge a tire with the body. At half
    // scale the same erosion separates wider links. Only retry a weak fit on
    // an interior crop, and require a regular footprint on the second pass.
    const offset = points ? diagonalOffset(points) : Infinity;
    if (offset > 0.2 && Math.max(width, height) >= sampleEdge &&
        box.x > 0.01 && box.y > 0.01 && box.x + box.width < 0.99 && box.y + box.height < 0.99) {
      const alternate = measure(sampleEdge / 2);
      if (alternate && diagonalOffset(alternate) < Math.min(offset, 0.3)) points = alternate;
    }
    return points?.map(({ x, y }) => ({ x: box.x + x * box.width, y: box.y + y * box.height })) ?? null;
  };
}

export function estimateWheelPoints({ data, width, height }, maxDiagonalOffset = Infinity) {
  const size = width * height;
  const luminance = new Uint8Array(size);
  const yellow = new Uint8Array(size);
  for (let pixel = 0; pixel < size; pixel++) {
    const red = data[4 * pixel];
    const green = data[4 * pixel + 1];
    const blue = data[4 * pixel + 2];
    luminance[pixel] = (red + 2 * green + blue) / 4;
    // Warm reflections can have a blue deficit too. Require saturated rim paint.
    const paint = Math.min(red, green);
    yellow[pixel] = paint > 65 && paint - blue > Math.max(28, 0.28 * paint);
  }

  // Erosion separates tire tread from the chassis and the thin suspension arms.
  const tires = [26, 52, 68, 84, 98].flatMap((threshold) => {
    const dark = luminance.map((value) => Number(value < threshold));
    const core = erode(erode(dark, width, height), width, height);
    const inner = erode(erode(core, width, height), width, height);
    return [...components(core, width, height), ...components(inner, width, height)];
  });
  const rims = components(yellow, width, height).filter((rim) =>
    rim.area > 0.004 && (tires.some((tire) => distance(rim, tire) < 0.17) || hasDarkSurround(rim)),
  );
  function hasDarkSurround({ x, y, area }) {
    const rimRadius = Math.sqrt(area * size / Math.PI);
    const radius = Math.ceil(2 * rimRadius);
    const centerX = Math.floor(x * width);
    const centerY = Math.floor(y * height);
    let dark = 0;
    let samples = 0;
    for (let row = Math.max(0, centerY - radius); row < Math.min(height, centerY + radius + 1); row++) {
      for (let column = Math.max(0, centerX - radius); column < Math.min(width, centerX + radius + 1); column++) {
        const offset = Math.hypot(row - centerY, column - centerX);
        if (offset < rimRadius || offset > radius) continue;
        samples++;
        dark += Number(luminance[row * width + column] < 80);
      }
    }
    return dark > samples * 0.18;
  }
  const candidates = [...tires, ...rims].map((point) => {
    const rimArea = rims.includes(point) ? point.area : 0;
    return {
      ...point,
      rimArea,
      score: Math.min(point.area, 0.025) * 7 + point.fill * 0.16 + (rimArea ? 0.12 : 0),
    };
  });

  // Try several orientations and require four separate landmarks spanning the box.
  let best = null;
  let bestScore = -Infinity;
  for (const angle of [0, Math.PI / 8, Math.PI / 4, 3 * Math.PI / 8]) {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const quadrants = [[], [], [], []];
    for (const point of candidates) {
      const dx = point.x - 0.5;
      const dy = point.y - 0.5;
      const x = dx * cos + dy * sin;
      const y = dy * cos - dx * sin;
      const index = y < 0 ? (x < 0 ? 0 : 1) : (x < 0 ? 3 : 2);
      quadrants[index].push(point);
    }
    const ranked = quadrants.map((points) => points
      .sort((a, b) => candidateScore(b) - candidateScore(a))
      .filter((point, index, sorted) => !sorted.slice(0, index).some((other) => distance(point, other) < 0.09))
      .slice(0, 4));
    for (const a of ranked[0]) for (const b of ranked[1]) {
      for (const c of ranked[2]) for (const d of ranked[3]) {
        const wheels = [a, b, c, d];
        const fit = quadrilateralScore(wheels, maxDiagonalOffset);
        const score = fit + wheels.reduce((sum, point) => sum + candidateScore(point), 0);
        if (score > bestScore) {
          best = wheels;
          bestScore = score;
        }
      }
    }
  }
  if (!best) return null;

  return orderByAxle(best, width, height, data);
}

// The chassis fills the middle of each axle. Along the sides, the space
// between tires usually shows the ground. Sample strips just inside the
// wheel quadrilateral so perspective and camera rotation move them with it.
function bodySupport(a, b, c, d, width, height, data) {
  let occupied = 0;
  for (let i = 0; i < 11; i++) {
    const t = 0.38 + i * 0.024;
    const x = a.x + t * (b.x - a.x), y = a.y + t * (b.y - a.y);
    const dx = d.x + t * (c.x - d.x) - x, dy = d.y + t * (c.y - d.y) - y;
    for (let j = 0; j < 6; j++) {
      const u = j * 0.03;
      const index = 4 * (Math.floor((y + u * dy) * height) * width + Math.floor((x + u * dx) * width));
      const r = data[index], g = data[index + 1], blue = data[index + 2];
      if (r + 2 * g + blue < 340 || Math.max(r, g, blue) - Math.min(r, g, blue) > 48) occupied++;
    }
  }
  return occupied / 66;
}

// Viewed end-on, the wheelbase can project to half the length of an
// axle. Tire tread still runs along the body. Compare the spread of each
// dark component along both possible body axes in crop pixels.
function treadDirection(wheels, width, height) {
  function direction(a, b, c, d) {
    const x = (a.x + b.x - c.x - d.x) * width;
    const y = (a.y + b.y - c.y - d.y) * height;
    const length = Math.hypot(x, y);
    return { x: x / length, y: y / length };
  }
  const [a, b, c, d] = wheels;
  const first = direction(a, b, c, d), second = direction(b, c, d, a);
  if (Math.abs(first.x * second.x + first.y * second.y) > 0.5) return 0;
  let votes = 0;
  for (const { xx, xy, yy, rimArea } of wheels) {
    if (rimArea) continue;
    const spread = ({ x, y }) => x * x * xx + 2 * x * y * xy + y * y * yy;
    const difference = spread(first) - spread(second);
    // Round wheels and weakly elongated blobs give no useful direction.
    if (Math.abs(difference) > 0.35 * (xx + yy)) votes += Math.sign(difference);
  }
  return Math.abs(votes) >= 3 ? Math.sign(votes) : 0;
}

function orderByAxle(wheels, width, height, data) {
  const [a, b, c, d] = wheels;
  const rotated = [b, c, d, a];
  const tread = treadDirection(wheels, width, height);
  if (tread) return tread > 0 ? wheels : rotated;
  const support = (a, b, c, d) => bodySupport(a, b, c, d, width, height, data);
  const difference = support(a, b, c, d) + support(c, d, a, b) -
    support(b, c, d, a) - support(d, a, b, c);
  if (Math.abs(difference) > 0.22) return difference > 0 ? wheels : rotated;

  const rimOrder = [0, 1, 2, 3].sort((i, j) => wheels[j].rimArea - wheels[i].rimArea);
  const [first, second, third] = rimOrder;
  // Two clearly exposed outer rims on an adjacent edge identify the near side.
  // Perspective can make that side shorter in the image than either axle.
  if (
    Math.abs(first - second) % 2 === 1 &&
    wheels[second].rimArea >= 0.006 &&
    wheels[third].rimArea < wheels[second].rimArea * 0.65
  ) {
    const pairedAsAxle = Math.floor(first / 2) === Math.floor(second / 2);
    return pairedAsAxle ? rotated : wheels;
  }

  const pixelDistance = (u, v) => Math.hypot((u.x - v.x) * width, (u.y - v.y) * height);
  return pixelDistance(a, b) + pixelDistance(c, d) <= pixelDistance(b, c) + pixelDistance(d, a)
    ? wheels : rotated;
}

function erode(mask, width, height) {
  const result = new Uint8Array(mask.length);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      result[i] = mask[i] & mask[i - 1] & mask[i + 1] & mask[i - width] & mask[i + width];
    }
  }
  return result;
}

function components(mask, width, height) {
  const points = [];
  const queue = new Int32Array(mask.length);
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start]) continue;
    mask[start] = 0;
    queue[0] = start;
    let count = 1;
    let sumX = 0, sumY = 0, sumXX = 0, sumXY = 0, sumYY = 0;
    let left = width, right = 0, top = height, bottom = 0;
    for (let head = 0; head < count; head++) {
      const pixel = queue[head];
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      sumX += x;
      sumY += y;
      sumXX += x * x;
      sumXY += x * y;
      sumYY += y * y;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      if (x > 0 && mask[pixel - 1]) { mask[pixel - 1] = 0; queue[count++] = pixel - 1; }
      if (x < width - 1 && mask[pixel + 1]) { mask[pixel + 1] = 0; queue[count++] = pixel + 1; }
      if (y > 0 && mask[pixel - width]) { mask[pixel - width] = 0; queue[count++] = pixel - width; }
      if (y < height - 1 && mask[pixel + width]) { mask[pixel + width] = 0; queue[count++] = pixel + width; }
    }
    const area = count / mask.length;
    const spanX = right - left + 1;
    const spanY = bottom - top + 1;
    const fill = count / (spanX * spanY);
    const x = (sumX / count + 0.5) / width;
    const y = (sumY / count + 0.5) / height;
    // In a low side view the near wheels can project close to the crop
    // center. Only relax the exclusion zone for solid, substantial blobs.
    const minimumRadius = area > 0.009 && fill > 0.65 ? 0.19 : 0.245;
    if (
      area >= 0.0023 && area <= 0.095 && Math.min(spanX, spanY) >= 4 &&
      spanX <= width * 0.34 && spanY <= height * 0.39 &&
      Math.max(spanX, spanY) <= 4 * Math.min(spanX, spanY) &&
      fill >= 0.27 && Math.hypot(x - 0.5, y - 0.5) >= minimumRadius
    ) points.push({
      x, y, area, fill,
      xx: sumXX / count - (sumX / count) ** 2,
      xy: sumXY / count - (sumX / count) * (sumY / count),
      yy: sumYY / count - (sumY / count) ** 2,
    });
  }
  return points;
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function candidateScore({ x, y, score }) {
  return 0.55 * Math.hypot(x - 0.5, y - 0.5) + score;
}

function diagonalOffset([a, b, c, d]) {
  return Math.hypot(a.x + c.x - b.x - d.x, a.y + c.y - b.y - d.y);
}

function quadrilateralScore(wheels, maxDiagonalOffset) {
  const [a, b, c, d] = wheels;
  const cross = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const turns = [cross(a, b, c), cross(b, c, d), cross(c, d, a), cross(d, a, b)];
  const area = (turns[0] + turns[2]) / 2;
  const sides = [distance(a, b), distance(b, c), distance(c, d), distance(d, a)];
  if (turns.some((turn) => turn < 0.065) || area < 0.17 || Math.min(...sides) < 0.22) return -Infinity;
  // A nearly flat corner often comes from a mark on the hood between
  // two tires when the other axle is outside the frame.
  if (Math.min(...turns) < 0.32 * Math.max(...turns)) return -Infinity;
  const offset = diagonalOffset(wheels);
  if (offset > maxDiagonalOffset) return -Infinity;
  // A foreshortened footprint needs two diagonals with similar midpoints.
  if (area < 0.2 && offset > 0.15) return -Infinity;
  // Prefer landmarks that span the crop over paint near the chassis center.
  const centerOffset = Math.hypot(a.x + b.x + c.x + d.x - 2, a.y + b.y + c.y + d.y - 2);
  return area * 1.2 - offset * 0.85 - centerOffset * 0.45;
}

// Opposite edge averages give the axle and longitudinal vectors in pixels.
// Only blend a common scale into near-overhead views. A tilted camera can
// foreshorten either axis, and axle order alone doesn't identify the front.
export function fitWheelGeometry(points, { width, height }, profile) {
  if (points?.length !== 4 || !profile?.track || !profile.wheelbase) return points;
  const track = (profile.track + (profile.rearTrack ?? profile.track)) / 2;
  const [a, b, c, d] = points;
  const across = { x: (b.x - a.x + c.x - d.x) / 2, y: (b.y - a.y + c.y - d.y) / 2 };
  const along = { x: (d.x - a.x + c.x - b.x) / 2, y: (d.y - a.y + c.y - b.y) / 2 };
  const pixels = v => Math.hypot(v.x * width, v.y * height);
  const span = pixels(across), base = pixels(along);
  if (!span || !base) return points;
  const cosine = (across.x * along.x * width ** 2 + across.y * along.y * height ** 2) / (span * base);
  const scaleRatio = (base / profile.wheelbase) / (span / track);
  const disagreement = Math.max(Math.abs(cosine), Math.abs(Math.log(scaleRatio)));
  if (disagreement >= 0.25) return points;

  // Split the correction symmetrically around the observed center, keeping
  // individual wheel offsets and fading out as perspective increases.
  const weight = 0.25 * (1 - disagreement / 0.25);
  const lateral = weight * (Math.sqrt(scaleRatio) - 1);
  const longitudinal = weight * (1 / Math.sqrt(scaleRatio) - 1);
  return points.map((point, i) => {
    const u = i === 0 || i === 3 ? -lateral : lateral;
    const v = i < 2 ? -longitudinal : longitudinal;
    return { ...point, x: point.x + u * across.x + v * along.x, y: point.y + u * across.y + v * along.y };
  });
}
