// The detector exports one class, rc_car, with ID 0.
const rcCarClassId = 0;
const minimumConfidence = 0.1;
const clamp = (number) => Math.min(1, Math.max(0, number));

function duplicate(a, b) {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const shared = width * height;
  const areaA = a.width * a.height;
  const areaB = b.width * b.height;
  const overlap = shared / (areaA + areaB - shared);
  if (overlap > 0.75) return true;
  // Blur can produce a much weaker second box that includes part of the
  // floor. Require both a strong score difference and near containment.
  const coverage = shared / Math.min(areaA, areaB);
  if (b.confidence < 0.2 && a.confidence >= 3 * b.confidence && overlap >= 0.5 && coverage >= 0.85) return true;
  // A clipped car often has a second, nested prediction of just its visible end.
  // Keep the stricter threshold for adjacent cars and detections away from the edge.
  if (overlap < 0.55 || coverage < 0.95) return false;
  return (a.x < 0.01 && b.x < 0.01) || (a.y < 0.01 && b.y < 0.01) ||
    (a.x + a.width > 0.99 && b.x + b.width > 0.99) ||
    (a.y + a.height > 0.99 && b.y + b.height > 0.99);
}

export function boxesInVideo(output, { left, top, width, height }) {
  const boxes = [];
  // The end-to-end export emits 300 rows of [x1, y1, x2, y2, score, class].
  for (let row = 0; row < output.length; row += 6) {
    const x1 = output[row];
    const y1 = output[row + 1];
    const x2 = output[row + 2];
    const y2 = output[row + 3];
    const confidence = output[row + 4];
    const classId = output[row + 5];
    if (!(confidence >= minimumConfidence) || classId !== rcCarClassId) continue;

    const x = clamp((x1 - left) / width);
    const y = clamp((y1 - top) / height);
    const boxWidth = clamp((x2 - left) / width) - x;
    const boxHeight = clamp((y2 - top) / height) - y;
    if (boxWidth > 0 && boxHeight > 0) {
      boxes.push({ x, y, width: boxWidth, height: boxHeight, confidence });
    }
  }
  // Keep the higher-confidence box when predictions nearly coincide.
  const distinct = [];
  for (const box of boxes.sort((a, b) => b.confidence - a.confidence)) {
    if (!distinct.some((other) => duplicate(other, box))) distinct.push(box);
  }
  return distinct;
}
