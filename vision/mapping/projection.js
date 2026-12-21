// Row-major homographies multiply column vectors. Preserve the sign of
// projective depth: calibration must put the visible floor on the positive side.
function inverse([a, b, c, d, e, f, g, h, i]) {
  const adj = [
    e*i - f*h, c*h - b*i, b*f - c*e,
    f*g - d*i, a*i - c*g, c*d - a*f,
    d*h - e*g, b*g - a*h, a*e - b*d,
  ];
  const det = a * adj[0] + b * adj[3] + c * adj[6];
  const scale = Math.abs(a * adj[0]) + Math.abs(b * adj[3]) + Math.abs(c * adj[6]);
  if (!Number.isFinite(det) || Math.abs(det) <= scale * 1e-12) throw new RangeError("singular projection");
  return adj.map((value) => value / det);
}

function project([a, b, c, d, e, f, g, h, i], { x, y }) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const w = g*x + h*y + i;
  if (!(w > 1e-9 * (Math.abs(g*x) + Math.abs(h*y) + Math.abs(i)))) return null;
  const u = (a*x + b*y + c) / w;
  const v = (d*x + e*y + f) / w;
  return Number.isFinite(u) && Number.isFinite(v) ? { x: u, y: v } : null;
}

// The optional vertical column must use the scale of inverse(imageToGround).
// A flat homography alone cannot correct an elevated wheel hub.
export function createProjection(imageToGround, vertical = null) {
  if (imageToGround.length !== 9 || !imageToGround.every(Number.isFinite) ||
      (vertical && (vertical.length !== 3 || !vertical.every(Number.isFinite)))) {
    throw new TypeError("Invalid camera calibration");
  }
  const floor = Array.from(imageToGround);
  if (vertical) vertical = Array.from(vertical);
  const camera = inverse(floor);
  function plane(height) {
    if (!vertical || !Number.isFinite(height) || height < 0) return null;
    return camera.map((value, i) => i % 3 === 2 ? value + vertical[(i - 2) / 3] * height : value);
  }
  return {
    toGround(point, height = 0) {
      if (height === 0) return project(floor, point);
      const raised = plane(height);
      if (!raised) return null;
      try { return project(inverse(raised), point); } catch { return null; }
    },
    toPixel(point, height = 0) {
      const matrix = height === 0 ? camera : plane(height);
      return matrix && project(matrix, point);
    },
  };
}

// Inputs are independent distance checks, never the calibration distances.
// These conservative experimental tolerances do not qualify hardware use.
export function scaleEvidence(sources, checks = []) {
  if (!sources.length) return { state: "unscaled" };
  const { metresPerUnit, source } = sources[0];
  const positive = (v) => Number.isFinite(v) && v > 0;
  if (!sources.every((s) => s.source && positive(s.metresPerUnit) &&
      Math.abs(s.metresPerUnit / metresPerUnit - 1) <= 0.05)) {
    return { state: "lost", reason: "Invalid or conflicting scale sources" };
  }
  if (!checks.every(({ units, metres }) => positive(units) && positive(metres) &&
      Math.abs(units * metresPerUnit - metres) <= Math.min(0.1, 0.05 * metres))) {
    return { state: "lost", reason: "Distance check failed" };
  }
  return { state: checks.length >= 2 ? "validated" : "estimated", source, metresPerUnit };
}

function multiply(a, b) {
  return Array.from({ length: 9 }, (_, i) => {
    const row = i - i % 3, col = i % 3;
    return a[row]*b[col] + a[row + 1]*b[col + 3] + a[row + 2]*b[col + 6];
  });
}

// Each basis maps the first three homogeneous unit vectors to the first
// three points and their sum to the fourth. This also handles a zero h33.
function basis(points) {
  if (!points.every((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y))) throw new Error("Invalid calibration point");
  const [a, b, c, d] = points;
  const matrix = [a.x, b.x, c.x, a.y, b.y, c.y, 1, 1, 1];
  const inv = inverse(matrix);
  const weights = [0, 3, 6].map((i) => inv[i]*d.x + inv[i + 1]*d.y + inv[i + 2]);
  return matrix.map((v, i) => v * weights[i % 3]);
}

export function calibrateGround(corners, checks = []) {
  if (corners.length !== 4) throw new Error("Choose four corresponding ground and image points");
  const pixels = corners.map((p) => p.pixel);
  const ground = corners.map((p) => p.ground);
  let matrix = multiply(basis(ground), inverse(basis(pixels)));
  const depths = pixels.map(({ x, y }) => matrix[6]*x + matrix[7]*y + matrix[8]);
  if (depths.every((v) => v < 0)) matrix = matrix.map((v) => -v);
  else if (!depths.every((v) => v > 0)) throw new Error("Calibration crosses the horizon");
  const camera = createProjection(matrix);
  const near = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) <= 1;
  const distances = checks.map(({ a, b, metres }, index) => {
    const repeated = checks.slice(0, index).some((p) =>
      (near(a, p.a) && near(b, p.b)) || (near(b, p.a) && near(a, p.b)));
    if (repeated || (pixels.some((p) => near(a, p)) && pixels.some((p) => near(b, p)))) {
      throw new Error("Use independent distance checks");
    }
    const left = camera.toGround(a), right = camera.toGround(b);
    const units = left && right ? Math.hypot(left.x - right.x, left.y - right.y) : null;
    return { units, metres };
  });
  const scale = scaleEvidence([{ source: "measured ground", metresPerUnit: 1 }], distances);
  return { matrix, scale, distances };
}

// Only compose transforms from the calibrated anchor's uninterrupted segment.
export function projectFrame(calibration, toAnchor) {
  if (!toAnchor || toAnchor.length !== 9 || !toAnchor.every(Number.isFinite)) throw new Error("Invalid anchor transform");
  return createProjection(multiply(calibration.matrix, toAnchor));
}
