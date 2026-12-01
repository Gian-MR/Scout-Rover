export const COURSE = Object.freeze({ width: 20, height: 12 });
export const COLUMNS = 40;
export const ROWS = 24;
export const HOME = Object.freeze({ x: 5.75, y: 7.75, heading: -Math.PI * 58 / 180, speed: 0, steering: 0 });

export function courseViewport(width, height, simulated) {
  const scale = Math.min(width / COURSE.width, height / COURSE.height);
  const w = simulated ? COURSE.width * scale : width;
  const h = simulated ? COURSE.height * scale : height;
  return { left: (width - w) / 2, top: (height - h) / 2, width: w, height: h };
}

export function toMeters(point) {
  return { x: (point.x + 0.5) * COURSE.width / COLUMNS, y: (point.y + 0.5) * COURSE.height / ROWS };
}

export function obstacleInMeters({ left, right, top, bottom }) {
  return {
    left: left * COURSE.width / COLUMNS,
    right: (right + 1) * COURSE.width / COLUMNS,
    top: top * COURSE.height / ROWS,
    bottom: (bottom + 1) * COURSE.height / ROWS,
  };
}

export function drawCourse(ctx, viewport, terrain) {
  const { left, top, width, height } = viewport;
  const scale = width / COURSE.width;
  ctx.save();
  ctx.translate(left, top);
  ctx.fillStyle = "#162023";
  ctx.fillRect(0, 0, width, height);
  if (terrain?.complete && terrain.naturalWidth) {
    const zoom = Math.max(width / terrain.naturalWidth, height / terrain.naturalHeight);
    const cropWidth = width / zoom;
    const cropHeight = height / zoom;
    ctx.drawImage(terrain, (terrain.naturalWidth - cropWidth) / 2,
      (terrain.naturalHeight - cropHeight) / 2, cropWidth, cropHeight, 0, 0, width, height);
  }
  ctx.lineWidth = 1;

  // Rulers follow the same top-left origin as goal coordinates.
  const step = width < 420 ? 4 : 2;
  ctx.font = "10px monospace";
  ctx.fillStyle = "#f2f0e1";
  ctx.shadowColor = "#21180e";
  ctx.shadowBlur = 3;
  for (let x = step; x < COURSE.width; x += step) {
    ctx.fillRect(x * scale, 0, 1, 5);
    ctx.fillText(x + "m", x * scale + 4, 13);
  }
  for (let y = step; y < COURSE.height; y += step) {
    ctx.fillRect(0, y * scale, 5, 1);
    ctx.fillText(y + "m", 8, y * scale - 4);
  }
  ctx.strokeStyle = "#607470";
  ctx.strokeRect(0.5, 0.5, width - 1, height - 1);
  ctx.restore();
}

export function drawVehicle(ctx, rover, vehicle, viewport) {
  const scale = viewport.width / COURSE.width;
  const length = vehicle.length * scale, width = vehicle.width * scale;
  ctx.save();
  ctx.translate(viewport.left + rover.x * scale, viewport.top + rover.y * scale);
  ctx.rotate(rover.heading);
  // Keep the heading cue readable even when the physical footprint is tiny.
  const radius = Math.max(11, Math.hypot(length, width) / 2 + 3);
  ctx.beginPath();
  ctx.arc(0, 0, radius, 0, Math.PI * 2);
  ctx.strokeStyle = "#a6ffce85";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(radius + 6, 0);
  ctx.lineTo(radius + 1, -3);
  ctx.lineTo(radius + 1, 3);
  ctx.fillStyle = "#c1ffdb";
  ctx.fill();

  ctx.save();
  ctx.translate(length * 0.035, width * 0.10);
  ctx.fillStyle = "#21181075";
  ctx.beginPath();
  ctx.ellipse(0, 0, length * 0.53, width * 0.50, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  const halfAxle = Math.min(vehicle.wheelbase * scale / 2, length * 0.35);
  for (const axle of [-1, 1]) {
    for (const side of [-1, 1]) {
      ctx.save();
      ctx.translate(axle * halfAxle, side * width * 0.38);
      if (axle === 1) ctx.rotate(rover.steering);
      ctx.fillStyle = "#070c0e";
      ctx.fillRect(-length * 0.14, -width * 0.12, length * 0.28, width * 0.24);
      ctx.fillStyle = "#484745";
      for (const tread of [-0.08, 0, 0.08]) {
        ctx.fillRect(length * tread, -width * 0.10, length * 0.025, width * 0.20);
      }
      ctx.restore();
    }
  }
  ctx.scale(length, width);
  const paint = ctx.createLinearGradient(0, -0.30, 0, 0.30);
  paint.addColorStop(0, "#928300");
  paint.addColorStop(0.32, "#fff247");
  paint.addColorStop(0.75, "#edcb0d");
  paint.addColorStop(1, "#84720e");
  ctx.fillStyle = paint;
  ctx.beginPath();
  ctx.moveTo(-0.48, -0.28);
  ctx.lineTo(0.25, -0.30);
  ctx.lineTo(0.5, -0.17);
  ctx.lineTo(0.5, 0.17);
  ctx.lineTo(0.25, 0.30);
  ctx.lineTo(-0.48, 0.28);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#37283e";
  ctx.beginPath();
  ctx.moveTo(-0.30, -0.22);
  ctx.lineTo(0.08, -0.18);
  ctx.lineTo(0.20, 0);
  ctx.lineTo(0.08, 0.18);
  ctx.lineTo(-0.30, 0.22);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#b5a1bb";
  ctx.fillRect(-0.05, -0.14, 0.055, 0.28);
  ctx.fillStyle = "#d5f2df";
  ctx.fillRect(-0.5, -0.38, 0.08, 0.76);
  ctx.restore();
}
