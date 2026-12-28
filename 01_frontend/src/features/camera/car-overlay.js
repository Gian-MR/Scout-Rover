import { frameFit } from "./video-frame.js";

export function drawRoverTrack(ctx, observation, geometry, media, canvasWidth, canvasHeight, wheels, heading, profileName) {
  if (!observation || (!observation.box && !observation.candidates.length)) return;
  const frame = frameFit(media, canvasWidth, canvasHeight);
  if (!frame) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(frame.left, frame.top, frame.width, frame.height);
  ctx.clip();
  ctx.lineJoin = "round";
  ctx.font = "600 12px system-ui, sans-serif";
  ctx.textBaseline = "middle";
  for (const candidate of observation.candidates) {
    drawDetection(ctx, frame, candidate, "#ff7474");
  }
  if (observation.box) drawDetection(ctx, frame, observation.box, "#a1ffca", geometry, profileName);
  if (wheels) drawSkeleton(ctx, frame, wheels, observation.box && geometry?.heading ? null : heading);
  ctx.restore();
}

function drawSkeleton(ctx, frame, points, heading) {
  const wheels = points.map(({ x, y }) => ({ x: frame.left + x * frame.width, y: frame.top + y * frame.height }));
  const midpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const axleCenters = [midpoint(wheels[0], wheels[1]), midpoint(wheels[2], wheels[3])];
  const chassis = wheels.map(({ x, y }, index) => {
    const axle = axleCenters[Math.floor(index / 2)];
    return { x: x + (axle.x - x) * 0.42, y: y + (axle.y - y) * 0.42 };
  });
  const scale = Math.max(0.35, Math.min(1, Math.hypot(wheels[0].x - wheels[1].x, wheels[0].y - wheels[1].y) / 75));
  ctx.beginPath();
  ctx.moveTo(chassis[0].x, chassis[0].y);
  for (const point of chassis.slice(1)) ctx.lineTo(point.x, point.y);
  ctx.closePath();
  ctx.moveTo(axleCenters[0].x, axleCenters[0].y);
  ctx.lineTo(axleCenters[1].x, axleCenters[1].y);
  for (const [index, wheel] of wheels.entries()) {
    ctx.moveTo(chassis[index].x, chassis[index].y);
    ctx.lineTo(wheel.x, wheel.y);
  }
  ctx.lineCap = "round";
  ctx.strokeStyle = "#08120e";
  ctx.lineWidth = 5 * scale;
  ctx.stroke();
  ctx.strokeStyle = "#8bdcff";
  ctx.lineWidth = 2.5 * scale;
  ctx.stroke();

  ctx.fillStyle = "#8bdcff";
  ctx.strokeStyle = "#08120e";
  ctx.lineWidth = 2 * scale;
  for (const wheel of wheels) {
    ctx.beginPath();
    ctx.arc(wheel.x, wheel.y, 5 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  if (heading?.front != null) {
    drawHeading(ctx, midpoint(...axleCenters), axleCenters[heading.front], heading.source);
  }
}

function drawHeading(ctx, center, front, source) {
  const dx = front.x - center.x, dy = front.y - center.y;
  const length = Math.hypot(dx, dy) * 1.18;
  const size = Math.min(13, length * 0.55);
  ctx.save();
  ctx.translate(center.x, center.y);
  ctx.rotate(Math.atan2(dy, dx));
  ctx.beginPath();
  ctx.moveTo(0, -size * 0.17);
  ctx.lineTo(length - size, -size * 0.17);
  ctx.lineTo(length - size, -size * 0.58);
  ctx.lineTo(length, 0);
  ctx.lineTo(length - size, size * 0.58);
  ctx.lineTo(length - size, size * 0.17);
  ctx.lineTo(0, size * 0.17);
  ctx.closePath();
  ctx.strokeStyle = "#08120e";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = source === "memory" ? "#ffb354" : "#62ffac";
  ctx.fill();
  ctx.restore();
}

function drawDetection(ctx, frame, box, color, geometry, profileName) {
  const toCanvas = ({ x, y }) => ({
    x: frame.left + x * frame.width,
    y: frame.top + y * frame.height,
  });
  const { x: left, y: top } = toCanvas(box);
  const width = box.width * frame.width;
  const height = box.height * frame.height;
  const corners = geometry?.outline?.map(toCanvas);
  const trace = () => {
    ctx.beginPath();
    if (corners) {
      ctx.moveTo(corners[0].x, corners[0].y);
      for (const point of corners.slice(1)) ctx.lineTo(point.x, point.y);
      ctx.closePath();
    } else {
      ctx.rect(left, top, width, height);
    }
  };

  trace();
  ctx.strokeStyle = "#08120e";
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.stroke();

  if (geometry?.heading) {
    const start = toCanvas(geometry.heading.from);
    const direction = toCanvas(geometry.heading.to);
    const end = corners ? {
      x: (corners[0].x + corners[1].x) / 2,
      y: (corners[0].y + corners[1].y) / 2,
    } : null;
    const dx = (end ?? direction).x - start.x;
    const dy = (end ?? direction).y - start.y;
    const distance = Math.hypot(dx, dy);
    if (distance > 0) {
      const angle = Math.atan2(dy, dx);
      const length = end ? distance : Math.max(12, Math.max(width, height) * 0.42);
      const head = Math.min(10, length * 0.4);
      const x = start.x + length * Math.cos(angle);
      const y = start.y + length * Math.sin(angle);
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(x, y);
      for (const side of [-1, 1]) {
        ctx.moveTo(x, y);
        ctx.lineTo(x - head * Math.cos(angle + side * 0.55), y - head * Math.sin(angle + side * 0.55));
      }
      ctx.lineCap = "round";
      ctx.strokeStyle = "#08120e";
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }
  }

  const detection = Number.isFinite(box.confidence)
    ? `Car confidence ${Math.round(box.confidence * 100)}%`
    : "RC car";
  const label = profileName ? `${profileName} · ${detection}` : detection;
  const labelHeight = 20;
  const labelWidth = Math.min(ctx.measureText(label).width + 12, frame.width);
  if (labelWidth > 12 && frame.height >= labelHeight) {
    const labelLeft = corners ? Math.min(...corners.map((point) => point.x)) : left;
    const labelTop = corners ? Math.min(...corners.map((point) => point.y)) : top;
    const x = Math.max(frame.left, Math.min(labelLeft, frame.left + frame.width - labelWidth));
    const y = Math.max(frame.top, Math.min(labelTop - labelHeight - 3, frame.top + frame.height - labelHeight));
    ctx.fillStyle = "#08120e";
    ctx.fillRect(x, y, labelWidth, labelHeight);
    ctx.fillStyle = color;
    ctx.fillText(label, x + 6, y + labelHeight / 2, labelWidth - 12);
  }
}
