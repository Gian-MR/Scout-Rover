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
