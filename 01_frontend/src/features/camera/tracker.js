const detector = new window.AR.Detector({ dictionaryName: "APRILTAG_36h11" });
const frame = document.createElement("canvas");
const context = frame.getContext("2d", { willReadFrequently: true });

export function detectAprilTag(video) {
  if (!video.videoWidth || video.readyState < 2) return null;

  const w = Math.min(video.videoWidth, 640);
  const h = Math.round((w * video.videoHeight) / video.videoWidth);

  if (frame.width !== w || frame.height !== h) {
    frame.width = w;
    frame.height = h;
  }
  context.drawImage(video, 0, 0, w, h);
  const tag = detector.detect(context.getImageData(0, 0, w, h)).find(({ id }) => id === 0);
  if (!tag) return null;

  const corners = tag.corners.map(({ x, y }) => ({ x: x / w, y: y / h }));
  const center = corners.reduce(
    (sum, { x, y }) => ({ x: sum.x + x / 4, y: sum.y + y / 4 }),
    { x: 0, y: 0 },
  );
  return { corners, center };
}

function videoFit(video, w, h) {
  if (!video.videoWidth || !video.videoHeight) return null;
  const scale = Math.min(w / video.videoWidth, h / video.videoHeight);
  const width = video.videoWidth * scale;
  const height = video.videoHeight * scale;
  return { left: (w - width) / 2, top: (h - height) / 2, width, height };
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
