export function scaleLabels(min, max, unit) {
  return `<div class="scale-labels"><span>${max}${unit}</span><span>${min}${unit}</span></div>`;
}
