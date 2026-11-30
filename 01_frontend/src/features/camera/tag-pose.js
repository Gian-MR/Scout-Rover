const focalLength = 1000;
const solver = new window.POS.Posit(1, focalLength);

export function parseCalibration(text) {
  const profile = JSON.parse(text);
  const { width, height, fx, fy, cx, cy, distortion = [0, 0, 0, 0, 0] } = profile ?? {};
  if (
    ![width, height, fx, fy].every((n) => Number.isFinite(n) && n > 0) ||
    ![cx, cy].every(Number.isFinite) ||
    !Array.isArray(distortion) || distortion.length !== 5 || !distortion.every(Number.isFinite)
  ) {
    throw new Error("Enter width, height, fx, fy, cx and cy, plus five distortion coefficients if available.");
  }
  return { width, height, fx, fy, cx, cy, distortion };
}

export function cameraIntrinsics(calibration, width, height) {
  if (!calibration || !width || !height) return null;
  const sx = width / calibration.width;
  const sy = height / calibration.height;
  if (Math.abs(sx / sy - 1) > 0.005) return null;
  return {
    fx: calibration.fx * sx,
    fy: calibration.fy * sy,
    cx: calibration.cx * sx,
    cy: calibration.cy * sy,
    distortion: calibration.distortion,
    width,
    height,
  };
}

function distort(x, y, [k1, k2, p1, p2, k3]) {
  const r2 = x * x + y * y;
  const radial = 1 + r2 * (k1 + r2 * (k2 + r2 * k3));
  return [
    x * radial + 2 * p1 * x * y + p2 * (r2 + 2 * x * x),
    y * radial + p1 * (r2 + 2 * y * y) + 2 * p2 * x * y,
  ];
}

function cameraRay(point, camera) {
  const dx = (point.x * camera.width - camera.cx) / camera.fx;
  const dy = (point.y * camera.height - camera.cy) / camera.fy;
  let x = dx;
  let y = dy;
  for (let i = 0; i < 12; i++) {
    const [projectedX, projectedY] = distort(x, y, camera.distortion);
    x += dx - projectedX;
    y += dy - projectedY;
  }
  const [projectedX, projectedY] = distort(x, y, camera.distortion);
  if (!(Math.hypot(projectedX - dx, projectedY - dy) < 0.001)) return null;
  // POSIT's image plane uses +Y up.
  return [x, -y, 1];
}

export function estimateTagPose(tag, side, camera) {
  if (tag?.corners?.length !== 4 || !Number.isFinite(side) || side <= 0 || !camera) return null;
  const rays = tag.corners.map((corner) => cameraRay(corner, camera));
  if (rays.some((ray) => !ray)) return null;
  const { bestError, bestTranslation, bestRotation } = solver.pose(
    rays.map(([x, y]) => ({ x: x * focalLength, y: y * focalLength })),
  );
  if (!(bestError >= 0) || !bestTranslation?.every(Number.isFinite) || !(bestTranslation[2] > 0)) {
    return null;
  }
  if (bestRotation?.length !== 3 || !bestRotation.every((row) => row.length === 3 && row.every(Number.isFinite))) {
    return null;
  }

  const [x, y, z] = bestTranslation;
  // Flip the camera and tag Y axes from POSIT. Camera axes are right, down, away;
  // tag axes are printed right, printed down (toward the rear), into the tag.
  return {
    position: [x * side, -y * side, z * side],
    rotation: bestRotation.map(([a, b, c], row) => row === 1 ? [-a, b, -c] : [a, -b, c]),
  };
}

export function estimateTagPosition(tag, side, camera) {
  return estimateTagPose(tag, side, camera)?.position ?? null;
}

export function projectRoverFootprint(pose, camera, dimensions) {
  if (!pose || !camera || !dimensions) return null;
  const { width, front, rear } = dimensions;
  if (![width, front, rear].every((value) => Number.isFinite(value) && value > 0)) return null;
  const halfWidth = width / 2;
  const corners = [
    [-halfWidth, -front],
    [halfWidth, -front],
    [halfWidth, rear],
    [-halfWidth, rear],
  ];
  const projected = corners.map(([right, back]) => {
    // The measured footprint is coplanar with the tag and centered across its width.
    const [x, y, z] = pose.rotation.map(
      ([columnRight, columnBack], row) => pose.position[row] + columnRight * right + columnBack * back,
    );
    if (!(z > 0)) return null;
    const [imageX, imageY] = distort(x / z, y / z, camera.distortion);
    return {
      x: (camera.fx * imageX + camera.cx) / camera.width,
      y: (camera.fy * imageY + camera.cy) / camera.height,
    };
  });
  return projected.every((point) => point && Number.isFinite(point.x) && Number.isFinite(point.y))
    ? projected
    : null;
}
