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

// A* over positive traversal costs. Unit pavement is the lower bound, so the
// octile distance never overestimates the remaining cost. Equal priorities
// are resolved deterministically by insertion and neighbor order.
export function planCostRoute({ rover, target, cols, rows, costs }) {
  const total = cols * rows;
  if (!Number.isSafeInteger(cols) || !Number.isSafeInteger(rows) || cols <= 0 || rows <= 0 ||
      total > 1000000 || costs.length !== total) throw new RangeError("Invalid cost grid");
  const index = (x, y) => y * cols + x;
  const open = (x, y) => {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= cols || y >= rows) return false;
    const cost = costs[index(x, y)];
    return Number.isFinite(cost) && cost >= 1;
  };
  if (!rover || !target || !open(rover.x, rover.y) || !open(target.x, target.y)) return [];
  const previous = new Int32Array(total).fill(-1);
  const best = new Float64Array(total).fill(Infinity);
  const heap = [];
  function push(x, y, distance, from) {
    const key = index(x, y);
    if (distance >= best[key]) return;
    previous[key] = from;
    best[key] = distance;
    const dx = Math.abs(target.x - x), dy = Math.abs(target.y - y);
    const score = distance + Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
    let i = heap.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent].score <= score) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = { x, y, key, score, distance };
  }
  function pop() {
    const first = heap[0], end = heap.pop();
    if (!heap.length) return first;
    let i = 0;
    while (2 * i + 1 < heap.length) {
      let child = 2 * i + 1;
      if (child + 1 < heap.length && heap[child + 1].score < heap[child].score) child++;
      if (heap[child].score >= end.score) break;
      heap[i] = heap[child];
      i = child;
    }
    heap[i] = end;
    return first;
  }
  push(rover.x, rover.y, 0, -1);
  while (heap.length) {
    const here = pop();
    if (here.distance > best[here.key]) continue;
    if (equal(here, target)) {
      const result = [];
      for (let i = here.key; i !== -1; i = previous[i]) result.push({ x: i % cols, y: Math.floor(i / cols) });
      return result.reverse();
    }
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const x = here.x + dx, y = here.y + dy;
      if ((!dx && !dy) || !open(x, y)) continue;
      if (dx && dy && (!open(here.x, y) || !open(x, here.y))) continue;
      const weight = (costs[here.key] + costs[index(x, y)]) / 2;
      push(x, y, here.distance + weight * (dx && dy ? Math.SQRT2 : 1), here.key);
    }
  }
  return [];
}
