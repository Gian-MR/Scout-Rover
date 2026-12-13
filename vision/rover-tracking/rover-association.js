const recoveryWindowMs = 1200;
const maxVisualGapMs = 250;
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

function sameEdge(box, previous, displaced = false) {
  // Clipping changes the extent normal to the edge. Compare the span along it.
  function compatible(start, length, oldStart, oldLength) {
    const shift = start + length / 2 - oldStart - oldLength / 2;
    const range = displaced ? 2.2 : 0.3;
    return length >= 0.6 * oldLength && length <= 1.6 * oldLength && Math.abs(shift) <= range * oldLength;
  }
  const horizontal = (box.y < 0.04 && previous.y < 0.04) ||
    (box.y + box.height > 0.96 && previous.y + previous.height > 0.96);
  const vertical = (box.x < 0.04 && previous.x < 0.04) ||
    (box.x + box.width > 0.96 && previous.x + previous.width > 0.96);
  const similar = (a, b) => Math.max(a, b) <= 3.5 * Math.min(a, b);
  return (horizontal && similar(box.height, previous.height) && compatible(box.x, box.width, previous.x, previous.width)) ||
    (vertical && similar(box.width, previous.width) && compatible(box.y, box.height, previous.y, previous.height));
}

// A blurred frame can split one car into front and rear detections. Require
// both parts to fit the measured footprint, together covering the whole car.
function splitDetection([a, b], tracked) {
  function spans(start, length, other, extent, target, size) {
    const near = Math.min(start, other);
    const far = Math.max(start + length, other + extent);
    return Math.abs(near - target) < size * 0.12 && Math.abs(far - target - size) < size * 0.12;
  }
  return spans(a.x, a.width, b.x, b.width, tracked.x, tracked.width) &&
    spans(a.y, a.height, b.y, b.height, tracked.y, tracked.height) &&
    [a, b].every((part) => part.width * part.height < 0.8 * tracked.width * tracked.height);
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

  function detections() {
    // A visual estimate must never become a selectable detector result.
    return observation.box && observation.box === lastMatch?.box
      ? [...observation.candidates, observation.box] : observation.candidates;
  }

  function lock(box, boxes, now) {
    const elapsed = lastMatch ? now - lastMatch.time : 0;
    const velocity = elapsed > 0 && observation.state === "confirmed"
      ? { x: (box.x - lastMatch.box.x) / elapsed, y: (box.y - lastMatch.box.y) / elapsed }
      : { x: 0, y: 0 };
    show("confirmed", boxes, box);
    lastMatch = { box, time: now, velocity, others: observation.candidates, returning: null };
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
      const boxes = detections();
      lastMatch = null;
      lock(box, boxes, lastSampleAt);
      return true;
    },
    deselect() {
      if (!observation.box) return;
      show("searching", detections());
      lastMatch = null;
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
    update(boxes, now, { tracked, resembles } = {}) {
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

      const { box, velocity, others, returning } = lastMatch;
      lastMatch.returning = null;
      const horizon = Math.min(elapsed, 250);
      const predicted = { ...box, x: box.x + velocity.x * horizon, y: box.y + velocity.y * horizon };
      const canPredict = observation.state === "confirmed" && elapsed < maxObservationAgeMs;
      const visual = tracked && canPredict && elapsed <= maxVisualGapMs ? tracked : null;
      const matches = boxes.filter((candidate) => nearby(candidate, box) ||
        (canPredict && elapsed <= maxVisualGapMs && sameEdge(candidate, box)) ||
        (canPredict && nearby(candidate, predicted)) || (visual && nearby(candidate, visual)));
      const knownOther = (candidate) => others.some((other) => followsBox(candidate, other));
      // Small changes at a border are normal when the car already fills the
      // frame. Only bridge a miss if the measured interior is still visible.
      const visible = visual && visual.x >= -0.08 * visual.width && visual.y >= -0.08 * visual.height &&
        visual.x + 0.92 * visual.width <= 1 && visual.y + 0.92 * visual.height <= 1;
      const split = visible && matches.length === 2 && !matches.some(knownOther) && splitDetection(matches, visual);
      if (visible && (!matches.length || split)) {
        // Never refresh the detector timestamp or publish YOLO confidence from image motion.
        show("confirmed", split ? boxes.filter((item) => !matches.includes(item)) : boxes, visual);
        return observation;
      }
      const [match] = matches;
      if (match) {
        const seenOther = observation.candidates.some((other) => other !== returning && followsBox(match, other));
        if (matches.length > 1 || knownOther(match) || seenOther) lose(boxes);
        else lock(match, boxes, now);
        return observation;
      }

      const arrivals = observation.state === "recovering" && resembles
        ? boxes.filter((candidate) => candidate.confidence >= 0.5 && sameEdge(candidate, box, true) && resembles(candidate)) : [];
      const [arrival] = arrivals;
      if (arrivals.length > 1 || (arrival && knownOther(arrival))) lose(boxes);
      else if (arrival && returning && nearby(arrival, returning)) lock(arrival, boxes, now);
      else {
        lastMatch.returning = arrival;
        show("recovering", boxes);
      }
      return observation;
    },
  };
}
