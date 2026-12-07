// The detector exports one class, rc_car, with ID 0.
const rcCarClassId = 0;
const minimumConfidence = 0.1;
const clamp = (number) => Math.min(1, Math.max(0, number));

function overlap(a, b) {
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const shared = width * height;
  return shared / (a.width * a.height + b.width * b.height - shared);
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
    if (!distinct.some((other) => overlap(box, other) > 0.75)) distinct.push(box);
  }
  return distinct;
}
