import { videoFit } from "./video-frame.js";

const detector = new window.AR.Detector({ dictionaryName: "APRILTAG_36h11" });
const frame = document.createElement("canvas");
const context = frame.getContext("2d", { willReadFrequently: true });

export function detectAprilTag(source) {
  const sourceWidth = source.videoWidth ?? source.width;
  const sourceHeight = source.videoHeight ?? source.height;
  if (!sourceWidth || !sourceHeight || (source.readyState ?? 2) < 2) return null;

  const w = Math.min(sourceWidth, 640);
  const h = Math.max(1, Math.round((w * sourceHeight) / sourceWidth));

  if (frame.width !== w || frame.height !== h) {
    frame.width = w;
    frame.height = h;
  }
  context.drawImage(source, 0, 0, w, h);
  const tag = detector.detect(context.getImageData(0, 0, w, h)).find(({ id }) => id === 0);
  if (!tag) return null;

  const corners = tag.corners.map(({ x, y }) => ({ x: x / w, y: y / h }));
  const center = corners.reduce(
    (sum, { x, y }) => ({ x: sum.x + x / 4, y: sum.y + y / 4 }),
    { x: 0, y: 0 },
  );
  return { id: tag.id, corners, center };
}

export function getTagHeading(tag) {
  if (!tag) return null;
  // The decoder restores printed corner order even when the tag rotates in the image.
  const [topLeft, topRight] = tag.corners;
  return {
    from: tag.center,
    to: {
      x: (topLeft.x + topRight.x) / 2,
      y: (topLeft.y + topRight.y) / 2,
    },
  };
}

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
