import { videoFit } from "./video-frame.js";

export function drawTag(ctx, detection, video, w, h) {
  if (!detection) return;
  const fit = videoFit(video, w, h);
  if (!fit) return;
  const toCanvas = (p) => ({
    x: fit.left + p.x * fit.width,
    y: fit.top + p.y * fit.height,
  });
  const px = detection.corners.map(toCanvas);
  ctx.strokeStyle = "#a1ffca";
  ctx.fillStyle = "#a1ffca";
  ctx.lineWidth = 3;
  ctx.beginPath();
  px.forEach((p, i) => ctx[i ? "lineTo" : "moveTo"](p.x, p.y));
  ctx.closePath();
  ctx.stroke();
  const center = toCanvas(detection.center);
  ctx.beginPath();
  ctx.arc(center.x, center.y, 4, 0, 2 * Math.PI);
  ctx.fill();
}
