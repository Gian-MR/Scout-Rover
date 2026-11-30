import { videoFit } from "./video-frame.js";

export function drawCarBoxes(ctx, boxes, video, canvasWidth, canvasHeight) {
  if (!boxes.length) return;
  const frame = videoFit(video, canvasWidth, canvasHeight);
  if (!frame) return;

  ctx.save();
  ctx.font = "600 12px system-ui, sans-serif";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#8bc5ff";
  for (const { x, y, width, height, confidence } of boxes) {
    const left = frame.left + x * frame.width;
    const top = frame.top + y * frame.height;
    ctx.strokeRect(left, top, width * frame.width, height * frame.height);

    const label = `Vehicle candidate ${Math.round(confidence * 100)}%`;
    const labelHeight = 20;
    const labelWidth = Math.min(ctx.measureText(label).width + 12, canvasWidth);
    const labelLeft = Math.max(0, Math.min(left, canvasWidth - labelWidth));
    const labelTop = top >= labelHeight ? top - labelHeight : top;
    ctx.fillStyle = "#8bc5ff";
    ctx.fillRect(labelLeft, labelTop, labelWidth, labelHeight);
    ctx.fillStyle = "#0a151e";
    ctx.fillText(label, labelLeft + 6, labelTop + labelHeight / 2, labelWidth - 12);
  }
  ctx.restore();
}
