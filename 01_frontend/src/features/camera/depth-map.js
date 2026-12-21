// Samples of the Inferno color map, ordered from far to near.
const inferno = [
  [0, 0, 4], [22, 11, 57], [66, 10, 104], [106, 23, 110],
  [147, 38, 103], [188, 55, 84], [221, 81, 58], [243, 116, 28],
  [252, 165, 10], [246, 215, 70], [252, 255, 164],
];
const palette = Array.from({ length: 256 }, (_, index) => {
  // Lift the far end out of near-black and give distant surfaces more colors.
  // The curve preserves depth order and keeps the nearest value at bright yellow.
  const depth = index / 255;
  const tone = 0.15 + 0.85 * depth ** 0.55;
  const position = tone * (inferno.length - 1);
  const low = Math.floor(position), high = Math.ceil(position);
  return inferno[low].map((color, channel) => color + (inferno[high][channel] - color) * (position - low));
});

export function paintDepth(heatmap, { depth, width, height }) {
  const context = heatmap.getContext("2d");
  let low = Infinity, high = -Infinity;
  for (const value of depth) {
    if (!Number.isFinite(value)) continue;
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  if (!Number.isFinite(high)) throw new Error("The model returned no finite depth values.");
  const range = high - low || 1;
  const pixels = context.createImageData(width, height);
  for (let index = 0; index < depth.length; index++) {
    const color = palette[Math.round(255 * (depth[index] - low) / range)] ?? palette[0];
    pixels.data.set(color, index * 4);
    pixels.data[index * 4 + 3] = 255;
  }
  heatmap.width = width;
  heatmap.height = height;
  context.putImageData(pixels, 0, 0);
  return { low, high };
}
