const confirmationGraceMs = 1000;
const maxObservationAgeMs = 750;
const awaitingTag = { state: "searching", box: null, tag: null, candidates: [] };
const lostRover = { state: "lost", box: null, tag: null, candidates: [] };

function contains(box, point, margin = 0) {
  const paddingX = box.width * margin;
  const paddingY = box.height * margin;
  return (
    point.x >= box.x - paddingX &&
    point.x <= box.x + box.width + paddingX &&
    point.y >= box.y - paddingY &&
    point.y <= box.y + box.height + paddingY
  );
}

function matchesTag(box, tag) {
  return (
    contains(box, tag.center) &&
    tag.corners.every((corner) => contains(box, corner, 0.08))
  );
}

function followsBox(box, previous) {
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

export function createRoverAssociation() {
  let observation = awaitingTag;
  let confirmedAt = null;
  let lastSampleAt = -Infinity;
  let oldestFrameAt = -Infinity;

  function clear(candidates = []) {
    const untracked = observation.state === "searching" ? awaitingTag : lostRover;
    observation = candidates.length ? { ...untracked, candidates } : untracked;
    confirmedAt = null;
  }

  function track(state, box, tag, boxes) {
    observation = { state, box, tag, candidates: boxes.filter((candidate) => candidate !== box) };
  }

  return {
    get observation() {
      return observation;
    },
    reset() {
      observation = awaitingTag;
      confirmedAt = null;
      lastSampleAt = oldestFrameAt = -Infinity;
    },
    expire(now) {
      oldestFrameAt = Math.max(oldestFrameAt, now - maxObservationAgeMs);
      if (lastSampleAt <= oldestFrameAt) {
        clear();
      } else if (confirmedAt !== null && now - confirmedAt >= confirmationGraceMs) {
        clear([observation.box, ...observation.candidates]);
      }
      return observation;
    },
    update(boxes, tag, now) {
      if (now <= lastSampleAt || now <= oldestFrameAt) return observation;
      lastSampleAt = now;
      if (confirmedAt !== null && now - confirmedAt >= confirmationGraceMs) clear();

      if (tag?.id === 0) {
        const matches = boxes.filter((box) => matchesTag(box, tag));
        if (matches.length === 1) {
          confirmedAt = now;
          track("confirmed", matches[0], tag, boxes);
        } else {
          clear(boxes);
        }
      } else if (observation.box) {
        const matches = boxes.filter((box) => followsBox(box, observation.box));
        if (matches.length === 1) {
          track("coasting", matches[0], null, boxes);
        } else {
          clear(boxes);
        }
      } else {
        clear(boxes);
      }
      return observation;
    },
  };
}
