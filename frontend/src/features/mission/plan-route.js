export const equal = (a, b) => a.x === b.x && a.y === b.y;

export function planRoute({ rover, target, cols, rows, blocked }) {
  if (!target) return [];
  const queue = [rover],
    previous = new Map([[rover.y * cols + rover.x, null]]);
  for (let n = 0; n < queue.length; n++) {
    const here = queue[n];
    if (equal(here, target)) {
      const result = [];
      let p = here;
      while (p) {
        result.push(p);
        p = previous.get(p.y * cols + p.x);
      }
      return result.reverse();
    }
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
    ]) {
      const x = here.x + dx,
        y = here.y + dy,
        key = y * cols + x;
      if (
        x < 0 ||
        x >= cols ||
        y < 0 ||
        y >= rows ||
        previous.has(key) ||
        blocked(x, y) ||
        blocked(x, here.y) ||
        blocked(here.x, y)
      )
        continue;
      previous.set(key, here);
      queue.push({ x, y });
    }
  }
  return [];
}
