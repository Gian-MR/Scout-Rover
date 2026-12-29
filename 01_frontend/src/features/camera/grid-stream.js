export function tileCorners(points) {
  if (points.length !== 4) return null;
  const turns = points.map(([x, y], i) => {
    const [u, v] = points[(i + 1) % 4], [a, b] = points[(i + 2) % 4];
    return (u - x) * (b - y) - (v - y) * (a - x);
  });
  if (turns.every(t => t > 200)) return points;
  if (turns.every(t => t < -200)) return [points[0], points[3], points[2], points[1]];
  return null;
}

export function cameraFoot({ toGrid, vertical }) {
  const [x, y, w] = toGrid.map(row => row.reduce((sum, n, i) => sum + n * vertical[i], 0));
  return Math.abs(w) > 1e-8 ? [x / w, y / w] : null;
}

const maxGap = 500;
const maxHeld = 450;

// The tracker follows a repeating pattern, so every step has to start from the
// previous frame. Media times are milliseconds. Hold frames while the operator
// marks a still image, then replay them to catch up with a moving camera.
export function createGridStream(onResult) {
  let run = 0, seq = 0, last = null;
  let active = false, holding = false, busy = false, draining = false;
  let queue = [];

  function stop() {
    run++;
    seq = 0;
    last = null;
    queue = [];
    active = holding = busy = draining = false;
  }

  function lose(reason) {
    stop();
    onResult({ state: "lost", reason });
  }

  async function advance(time, send) {
    const current = run;
    busy = true;
    try {
      const result = await send(seq++);
      if (current !== run) return;
      if (result.state === "lost") stop();
      onResult(result);
    } catch (error) {
      if (current === run) lose(error.message);
    } finally {
      if (current === run) busy = false;
    }
  }

  return {
    get active() { return active; },
    get holding() { return holding; },
    get behind() { return draining; },
    stop,
    hold() {
      stop();
      holding = true;
    },
    // Replays held frames from the calibrated one. Resolves once caught up.
    async start() {
      const held = holding ? queue : [], end = holding ? last : null;
      stop();
      active = true;
      queue = held;
      last = end;
      if (!queue.length) return;
      const current = run;
      draining = true;
      while (current === run && queue.length) {
        const { time, send } = queue.shift();
        await advance(time, send);
      }
      if (current === run) draining = false;
    },
    // Check before copying pixels for a frame that would be skipped.
    wants(time) {
      if (!active && !holding) return false;
      if (last === null || time < last) return true;
      return holding || draining ? time - last >= 100 : !busy && time - last >= 50;
    },
    async sample(time, send) {
      if (!active && !holding) return;
      const queued = holding || draining;
      if (busy && !queued) return;
      if (last !== null && (time <= last || time - last > maxGap)) return lose("video gap");
      if (queued && queue.length >= maxHeld) return lose("held too long");
      last = time;
      if (queued) queue.push({ time, send });
      else await advance(time, send);
    },
  };
}
