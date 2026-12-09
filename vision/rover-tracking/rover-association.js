const recoveryWindowMs = 1200;
const awaitingSelection = { state: "searching", box: null, candidates: [] };

export function followsBox(box, previous) {
  const left = Math.max(box.x, previous.x);
  const top = Math.max(box.y, previous.y);
  const right = Math.min(box.x + box.width, previous.x + previous.width);
  const bottom = Math.min(box.y + box.height, previous.y + previous.height);
  const intersection = Math.max(0, right - left) * Math.max(0, bottom - top);
  const union = box.width * box.height + previous.width * previous.height - intersection;
  return (
    intersection / union >= 0.25 &&
    box.width >= previous.width / 2 && box.width <= previous.width * 2 &&
    box.height >= previous.height / 2 && box.height <= previous.height * 2
  );
}

export function containsPoint(box, point, margin = 0) {
  const paddingX = box.width * margin;
  const paddingY = box.height * margin;
  return point.x >= box.x - paddingX && point.x <= box.x + box.width + paddingX &&
    point.y >= box.y - paddingY && point.y <= box.y + box.height + paddingY;
}

function nearby(box, previous) {
  if (box.width < previous.width / 2 || box.width > previous.width * 2 ||
      box.height < previous.height / 2 || box.height > previous.height * 2) return false;
  const dx = (box.x - previous.x + (box.width - previous.width) / 2) / previous.width;
  const dy = (box.y - previous.y + (box.height - previous.height) / 2) / previous.height;
  return Math.hypot(dx, dy) <= 0.65;
}

export function createRoverAssociation(maxObservationAgeMs = 750) {
  let observation = awaitingSelection;
  let lastMatch = null;
  let lastSampleAt = -Infinity;
  let oldestFrameAt = -Infinity;

  function show(state, boxes, box = null) {
    observation = { state, box, candidates: box ? boxes.filter((candidate) => candidate !== box) : boxes };
  }

  function lose(boxes) {
    lastMatch = null;
    show("lost", boxes);
  }

  function lock(box, boxes, now) {
    const elapsed = lastMatch ? now - lastMatch.time : 0;
    const velocity = elapsed > 0 && observation.state === "confirmed"
      ? { x: (box.x - lastMatch.box.x) / elapsed, y: (box.y - lastMatch.box.y) / elapsed }
      : { x: 0, y: 0 };
    lastMatch = { box, time: now, velocity };
    show("confirmed", boxes, box);
  }

  return {
    get observation() {
      return observation;
    },
    reset() {
      observation = awaitingSelection;
      lastMatch = null;
      lastSampleAt = oldestFrameAt = -Infinity;
    },
    select(candidateIndex) {
      const box = observation.candidates[candidateIndex];
      if (!box) return false;
      const boxes = observation.box ? [...observation.candidates, observation.box] : observation.candidates;
      lastMatch = null;
      lock(box, boxes, lastSampleAt);
      return true;
    },
    deselect() {
      if (!observation.box) return;
      lastMatch = null;
      show("searching", [...observation.candidates, observation.box]);
    },
    expire(now) {
      oldestFrameAt = Math.max(oldestFrameAt, now - maxObservationAgeMs);
      const stale = lastSampleAt <= oldestFrameAt;
      if (lastMatch && now - lastMatch.time >= recoveryWindowMs) {
        lose(stale ? [] : observation.candidates);
      } else if (stale && (observation.box || observation.candidates.length)) {
        show(lastMatch ? "recovering" : observation.state, []);
      }
      return observation;
    },
    update(boxes, now) {
      if (now <= lastSampleAt || now <= oldestFrameAt) return observation;
      lastSampleAt = now;
      if (!lastMatch) {
        show(observation.state, boxes);
        return observation;
      }

      const elapsed = now - lastMatch.time;
      if (elapsed >= recoveryWindowMs) {
        lose(boxes);
        return observation;
      }

      const { box, velocity } = lastMatch;
      const horizon = Math.min(elapsed, 250);
      const predicted = { ...box, x: box.x + velocity.x * horizon, y: box.y + velocity.y * horizon };
      const canPredict = observation.state === "confirmed" && elapsed < maxObservationAgeMs;
      const matches = boxes.filter((candidate) =>
        nearby(candidate, box) || (canPredict && nearby(candidate, predicted))
      );
      const [match] = matches;
      const couldBeAnotherCar = match && observation.candidates.some((candidate) => followsBox(match, candidate));
      if (matches.length > 1 || couldBeAnotherCar) lose(boxes);
      else if (match) lock(match, boxes, now);
      else show("recovering", boxes);
      return observation;
    },
  };
}
