const detector = new window.AR.Detector({ dictionaryName: "APRILTAG_36h11" });
const frame = document.createElement("canvas");
const context = frame.getContext("2d", { willReadFrequently: true });
export function detectRover(video) {
  if (!video.videoWidth || video.readyState < 2) return null;
  const w = Math.min(video.videoWidth, 640);
  const h = Math.round((w * video.videoHeight) / video.videoWidth);
  if (frame.width !== w || frame.height !== h) {
    frame.width = w;
    frame.height = h;
  }
  context.drawImage(video, 0, 0, w, h);
  const tag = detector
    .detect(context.getImageData(0, 0, w, h))
    .find((marker) => marker.id === 0);
  return tag?.corners.map((p) => ({ x: p.x / w, y: p.y / h })) ?? null;
}

export function drawTag(ctx, points, video, w, h) {
  if (!points) return;
  const scale = Math.min(w / video.videoWidth, h / video.videoHeight);
  const width = video.videoWidth * scale,
    height = video.videoHeight * scale;
  const px = points.map((p) => ({
    x: (w - width) / 2 + p.x * width,
    y: (h - height) / 2 + p.y * height,
  }));
  ctx.strokeStyle = "#a1ffca";
  ctx.fillStyle = "#a1ffca";
  ctx.lineWidth = 3;
  ctx.beginPath();
  px.forEach((p, i) => ctx[i ? "lineTo" : "moveTo"](p.x, p.y));
  ctx.closePath();
  ctx.stroke();
  const center = px.reduce((a, p) => ({ x: a.x + p.x / 4, y: a.y + p.y / 4 }), {
    x: 0,
    y: 0,
  });
  const front = { x: (px[0].x + px[1].x) / 2, y: (px[0].y + px[1].y) / 2 };
  ctx.beginPath();
  ctx.arc(center.x, center.y, 4, 0, 2 * Math.PI);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(center.x, center.y);
  ctx.lineTo(front.x, front.y);
  ctx.stroke();
}
