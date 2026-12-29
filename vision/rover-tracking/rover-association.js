import { lookDistance, looksDiffer } from "./rover-identity.js";

const recoveryWindowMs = 1200;
const maxVisualGapMs = 250;
// How much better one pairing of two cars must fit than the opposite one, to
// accept the selected car or to rule a box out.
const pairing = { accept: 0.12, reject: 0.06 };
const awaitingSelection = { state: "searching", box: null, candidates: [] };

function overlap(a, b) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  return width * height / (a.width * a.height + b.width * b.height - width * height);
}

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

// A selected detection can cover only part of the car. Accept the whole car around it.
export function grownFrom(box, previous) {
  const ratio = box.width * box.height / (previous.width * previous.height);
  return ratio >= 1 && ratio <= 3 && coversSameCar(box, previous);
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

const area = (box) => box.width * box.height;

// Loose predictions of one car can overlap without counting as duplicates in
// the detector. Neighboring cars overlap far less than this.
export function coversSameCar(a, b, share = 0.6) {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 && width * height >= share * Math.min(a.width * a.height, b.width * b.height);
}

// How far a car moved between two boxes. A side cut off by the image edge
// stays in place, so measure the opposite one.
function displacement(from, to) {
  function along(start, length, nextStart, nextLength) {
    const low = Math.min(start, nextStart) < 0.01, high = Math.max(start + length, nextStart + nextLength) > 0.99;
    if (low && high) return 0;
    const near = nextStart - start, far = nextStart + nextLength - start - length;
    return low ? far : high ? near : (near + far) / 2;
  }
  return { x: along(from.x, from.width, to.x, to.width), y: along(from.y, from.height, to.y, to.height) };
}

// The visible part of a box after moving it.
function shifted(box, { x, y }) {
  const left = Math.max(0, box.x + x), top = Math.max(0, box.y + y);
  const right = Math.min(1, box.x + box.width + x), bottom = Math.min(1, box.y + box.height + y);
  return right - left > 0.02 && bottom - top > 0.02 ? { ...box, x: left, y: top, width: right - left, height: bottom - top } : null;
}

// A much larger box around the selected car may be a nearer car behind it.
function duplicates(a, b) {
  return coversSameCar(a, b) && Math.max(area(a), area(b)) <= 1.5 * Math.min(area(a), area(b));
}

function closest(boxes, target) {
  const offset = (box) => Math.hypot(
    (box.x + box.width / 2 - target.x - target.width / 2) / target.width,
    (box.y + box.height / 2 - target.y - target.height / 2) / target.height,
  ) + Math.abs(Math.log(box.width * box.height / (target.width * target.height))) / 2;
  return boxes.reduce((best, box) => offset(box) < offset(best) ? box : best);
}

// identify(box) compares a detection with the selected car's remembered
// appearance and returns "same", "other", "unsure" or, for a cut off car while
// no other car has been seen, "partial". color(box) compares the paint alone,
// which works for cut off cars too.
export function createRoverAssociation(maxObservationAgeMs = 750) {
  let observation = awaitingSelection;
  let lastMatch = null;
  // A lock that was lost, rather than released, can return at any time.
  let seeking = false;
  let sighting = null;
  let lastSampleAt = -Infinity;
  let oldestFrameAt = -Infinity;
  // The most other cars recognized in one sample.
  let company = 0;
  let met = false;
  // Boxes recognized as other cars, or seen beside the locked one.
  let strangers = [];
  // How the locked car and those beside it looked last, to tell them apart
  // after a short interruption.
  let memory = null;
  // A turning camera moves every car alike, so one car shows where the rest went.
  let camera = null;

  function measureCamera(from, to, elapsed, now) {
    if (elapsed <= 0 || elapsed > 400) return;
    const { x, y } = displacement(from, to);
    camera = { x: x / elapsed, y: y / elapsed, time: now };
  }

  function cameraShift(elapsed, now) {
    return camera && now - camera.time <= 400 ? { x: camera.x * elapsed, y: camera.y * elapsed } : { x: 0, y: 0 };
  }

  // Two cars seen together are different, however alike they look later on.
  // Follow each other car from sample to sample, and return their verdicts.
  function followStrangers(boxes, now, identify, lean, own, look) {
    const verdicts = new Map(boxes.map((box) => [box, identify(box)]));
    const next = [];
    const moved = own?.box && shifted(own.box, cameraShift(now - own.time, now));
    const near = (box) => own ? Math.max(overlap(box, own.box), moved ? overlap(box, moved) : 0) : 0;
    let motion = null;
    for (const stranger of strangers) {
      const age = now - stranger.time;
      if (age > 600) continue;
      const expected = shifted(stranger.box, cameraShift(age, now));
      const shared = (box) => Math.max(overlap(box, stranger.box), expected ? overlap(box, expected) : 0);
      const box = boxes.reduce((best, item) => shared(item) > (best ? shared(best) : 0) ? item : best, null);
      const same = box && verdicts.get(box) === "same";
      const follows = box && (followsBox(box, stranger.box) || (expected && followsBox(box, expected))) && near(box) < shared(box) &&
        !looksDiffer(stranger.look, look?.(box));
      if (!follows) {
        next.push(stranger);
        continue;
      }
      // A car seen beside the locked one, or recognized as another one several
      // times, stays another car during an unbroken track, unless it clearly is
      // the locked one or looks like it for a while.
      const since = same ? stranger.since ?? now : null;
      const sure = stranger.beside || stranger.count >= 3;
      if (same && (!sure || age > 300 || shared(box) < 0.4 || lean?.(box) === "clear" || now - since >= 2000)) continue;
      const count = stranger.count + (identify(box) === "other" ? 1 : 0);
      verdicts.set(box, "other");
      if (!own && !motion) motion = [stranger.box, box, age];
      const known = next.find((item) => item.box === box);
      if (known) {
        // Two records of one car.
        known.count = Math.max(known.count, count);
        known.beside ||= stranger.beside;
      } else next.push({ box, time: now, since, count, beside: stranger.beside, look: look?.(box).view ? look(box) : stranger.look });
    }
    for (const [box, verdict] of verdicts) {
      if (verdict === "other" && !next.some((stranger) => stranger.box === box)) next.push({ box, time: now, since: null, count: 1, beside: false, look: look?.(box) });
    }
    strangers = next;
    if (motion) measureCamera(...motion, now);
    // A box inside another car's box is a part of that car.
    const others = boxes.filter((box) => verdicts.get(box) === "other");
    return (box) => {
      const verdict = verdicts.get(box) ?? identify(box);
      return verdict !== "same" && others.some((other) => other !== box && area(other) > area(box) && coversSameCar(box, other, 0.8))
        ? "other" : verdict;
    };
  }

  // Fits a car that was beside the locked one a moment ago, and not the locked one.
  function wasBeside(box, now, look, far = 0.1, gap = 0.06) {
    if (!memory || !look || now - memory.time > 3000) return false;
    const seen = look(box), own = lookDistance(memory.own, seen);
    return own < Infinity && own >= far && memory.others.some(({ look: other }) => lookDistance(other, seen) <= own - gap);
  }

  function show(state, boxes, box = null) {
    observation = { state, box, candidates: box ? boxes.filter((candidate) => candidate !== box) : boxes };
  }

  function lose(boxes) {
    lastMatch = null;
    seeking = true;
    show("lost", boxes);
  }

  // Appearance alone can restore a lock anywhere in the image. Require one
  // matching car in three samples, close together in time and position.
  function reacquire(boxes, now, identify, lean, color, paired) {
    if (!identify) return null;
    if (sighting && now - sighting.time > 600) sighting = null;
    let matches = boxes.filter((box) => box.confidence >= 0.35 && identify(box) === "same");
    // A close match is enough once every other known car is in view elsewhere.
    if (!matches.length && paired) matches = boxes.filter((box) => box.confidence >= 0.5 && paired(box));
    if (!matches.length && color) {
      matches = boxes.filter((box) => box.confidence >= 0.5 && identify(box) === "unsure" && color(box).verdict === "mine" &&
        // Close up, a car can be cut off on both sides and still show most of itself.
        (area(box) >= 0.4 || (company > 0 && elsewhere(boxes, identify, lean, color, box) >= company)));
    }
    if (!matches.length && lean && met) {
      matches = boxes.filter((box) => box.confidence >= 0.5 && lean(box) === "mine" && identify(box) !== "other" &&
        elsewhere(boxes, identify, lean, color, box) >= company);
    }
    // Recognized twice, then cut off by the image edge: still the same object.
    // A much smaller box there may be another car in front of it.
    if (!matches.length && sighting?.count === 2) {
      matches = boxes.filter((box) => box.confidence >= 0.5 && identify(box) === "unsure" && coversSameCar(box, sighting.box, 0.75) &&
        area(box) >= area(sighting.box) / 3);
    }
    if (!matches.length) return null;
    const [box] = matches;
    if (matches.some((other) => !coversSameCar(other, box))) {
      sighting = null;
      return null;
    }
    const again = sighting && (coversSameCar(box, sighting.box) || nearby(box, sighting.box));
    sighting = { box, time: now, count: again ? sighting.count + 1 : 1 };
    return sighting.count >= 3 ? box : null;
  }

  // Two cars of one color in view, and one known rival of that color: judge
  // them together. The better pairing is clear when neither car alone is.
  function contrasts(box, boxes, recognize, color, gap = pairing.accept) {
    const { verdict, own, other } = color(box);
    if (company > 1 || verdict === "foreign" || !(own <= 0.1 && other < Infinity)) return false;
    return boxes.some((rival) => {
      if (rival.confidence < 0.35 || coversSameCar(rival, box, 0.5)) return false;
      // A small box may be a part of the other car.
      const size = area(rival) / area(box);
      if (size < 0.25 || size > 4) return false;
      const paint = color(rival);
      // Recognized on its own, the rival must clearly fit the other car.
      if (paint.other > 0.1 || (recognize(rival) === "same" && gap < pairing.accept)) return false;
      return paint.verdict !== "foreign" && paint.own < Infinity && other + paint.own - own - paint.other >= gap;
    });
  }

  // Recognized other cars, apart from the one in this box. A car of another
  // color can't be confused with the selected one, so it doesn't count.
  function elsewhere(boxes, identify, lean, color, box = null) {
    const found = [];
    for (const other of boxes) {
      if (other.confidence < 0.35 || (identify(other) !== "other" && lean?.(other) !== "theirs")) continue;
      met = true;
      if (["foreign", "blank"].includes(color?.(other).verdict)) continue;
      if ([box, ...found].every((known) => !known || !coversSameCar(other, known, 0.3))) found.push(other);
    }
    return found.length;
  }

  function detections() {
    // A visual estimate must never become a selectable detector result.
    return observation.box && observation.box === lastMatch?.box
      ? [...observation.candidates, observation.box] : observation.candidates;
  }

  function lock(box, boxes, now, look) {
    const elapsed = lastMatch ? now - lastMatch.time : 0;
    const velocity = elapsed > 0 && observation.state === "confirmed"
      ? { x: (box.x - lastMatch.box.x) / elapsed, y: (box.y - lastMatch.box.y) / elapsed }
      : { x: 0, y: 0 };
    if (lastMatch) measureCamera(lastMatch.box, box, elapsed, now);
    show("confirmed", boxes, box);
    seeking = false;
    sighting = null;
    const others = observation.candidates.filter((candidate) => !duplicates(candidate, box));
    if (look) {
      const beside = observation.candidates.filter((other) => other.confidence >= 0.15 && !coversSameCar(other, box, 0.3))
        .map((other) => ({ look: look(other), time: now })).filter(({ look: other }) => other.view);
      const own = look(box);
      // A cut off view shows less of the car, so prefer the last whole one.
      const kept = memory?.own && !memory.own.cutOff && own.cutOff && now - memory.seen <= 1000;
      memory = { own: own.view && !kept ? own : memory?.own, seen: own.view && !kept ? now : memory?.seen, time: now,
        others: [...beside, ...(memory?.others.filter((other) => now - other.time <= 1000) ?? [])] };
    }
    for (const other of observation.candidates) {
      if (other.confidence >= 0.35 && !coversSameCar(other, box, 0.3) && !strangers.some((stranger) => stranger.box === other && stranger.beside)) {
        strangers.push({ box: other, time: now, since: null, count: 0, beside: true, look: look?.(other) });
      }
    }
    lastMatch = { box, time: now, velocity, others, returning: null, look: look?.(box) };
  }

  return {
    get observation() {
      return observation;
    },
    // Where to look closer for a car that was detected a moment ago.
    reacquire,
    lastSeen(now) {
      return lastMatch && now - lastMatch.time <= 500 ? lastMatch.box : null;
    },
    reset() {
      observation = awaitingSelection;
      lastMatch = sighting = null;
      seeking = false;
      lastSampleAt = oldestFrameAt = -Infinity;
      company = 0;
      met = false;
      strangers = [];
      camera = memory = null;
    },
    select(candidateIndex) {
      const box = observation.candidates[candidateIndex];
      if (!box) return false;
      const boxes = detections();
      lastMatch = memory = null;
      strangers = [];
      lock(box, boxes, lastSampleAt);
      return true;
    },
    deselect() {
      if (!observation.box) return;
      seeking = false;
      sighting = null;
      company = 0;
      met = false;
      strangers = [];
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
    update(boxes, now, { tracked, resembles, identify: recognize, lean, color, look } = {}) {
      if (now <= lastSampleAt || now <= oldestFrameAt) return observation;
      lastSampleAt = now;
      // A cut off car can't be recognized, but its paint can rule it out.
      let identify = recognize && ((box) => {
        const verdict = recognize(box);
        if (lean?.(box) !== "clear" && wasBeside(box, now, look)) return "other";
        if (color && verdict === "same" && lean?.(box) !== "clear" && boxes.some((other) => other !== box &&
          !coversSameCar(other, box, 0.3) && contrasts(other, [box], recognize, color))) return "other";
        if (!color || (verdict !== "unsure" && verdict !== "partial") || contrasts(box, boxes, recognize, color)) return verdict;
        return ["theirs", "foreign"].includes(color(box).verdict) || boxes.some((other) => other !== box && !coversSameCar(other, box, 0.3) &&
          contrasts(other, [box], recognize, color, pairing.reject)) ? "other" : verdict;
      });
      const paired = color && ((box) => recognize(box) === "unsure" && contrasts(box, boxes, recognize, color));
      if (identify) {
        identify = followStrangers(boxes, now, identify, lean,
          observation.state === "confirmed" ? { box: tracked ?? observation.box, time: tracked ? now : lastMatch?.time ?? now } : null, look);
      }
      if (identify) {
        // Count only cars seen whole. One car can look like two while it is cut off.
        company = Math.max(company, elsewhere(boxes.filter((box) => recognize(box) === "other"), identify, lean, color));
      }
      const found = identify && (lastMatch || seeking) && observation.state !== "confirmed"
        ? reacquire(boxes, now, identify, lean, color, paired) : null;
      if (!lastMatch) {
        if (found) lock(found, boxes, now, look);
        else show(observation.state, boxes);
        return observation;
      }

      const elapsed = now - lastMatch.time;
      if (elapsed >= recoveryWindowMs) {
        if (found) lock(found, boxes, now, look);
        else lose(boxes);
        return observation;
      }

      const { box, velocity, others, returning } = lastMatch;
      lastMatch.returning = null;
      const horizon = Math.min(elapsed, 250);
      const predicted = { ...box, x: box.x + velocity.x * horizon, y: box.y + velocity.y * horizon };
      const canPredict = observation.state === "confirmed" && elapsed < maxObservationAgeMs;
      const visual = tracked && canPredict && elapsed <= maxVisualGapMs ? tracked : null;
      // Looks unlike the car a moment ago.
      const sudden = (candidate) => elapsed <= 400 && looksDiffer(lastMatch.look, look?.(candidate)) && lean?.(candidate) !== "clear";
      let matches = boxes.filter((candidate) => nearby(candidate, box) || grownFrom(candidate, box) ||
        (canPredict && elapsed <= maxVisualGapMs && sameEdge(candidate, box)) ||
        (canPredict && nearby(candidate, predicted)) || (visual && nearby(candidate, visual)));
      // A car cut off by the image edge can't be recognized by its looks. It can
      // still be told apart if every other known car is in view somewhere else.
      const mustBe = (candidate) => met && candidate.confidence >= 0.5 && identify(candidate) === "unsure" &&
        sameEdge(candidate, box) && elsewhere(boxes, identify, lean, color, candidate) >= Math.max(company, others.filter((other) => other.confidence >= 0.5).length);
      if (identify) {
        // A pan can put another car where this one was. Position alone counts
        // only during an unbroken track that agrees with the measured motion,
        // or for a moment while the car stays cut off at the same image edge.
        const continuous = observation.state === "confirmed";
        // Closer to another car's paint, though not enough to rule it out.
        const rivalPaint = (candidate) => (color && color(candidate).own - color(candidate).other > (continuous ? 0.02 : 0.005)) || wasBeside(candidate, now, look, 0.03, 0.03);
        const turn = cameraShift(elapsed, now), away = shifted(box, turn);
        const turned = Math.abs(turn.x) > 0.4 * box.width || Math.abs(turn.y) > 0.4 * box.height;
        // Recognized somewhere else in view, so it isn't at the old position.
        const moved = boxes.filter((box) => box.confidence >= 0.5 && identify(box) === "same" && !sudden(box));
        matches = matches.filter((candidate) => {
          if (sudden(candidate)) return false;
          // The camera turned away from the old position. If other cars are around
          // ("partial" means none was seen), a car there now came from elsewhere.
          if (turned && !["same", "partial"].includes(identify(candidate)) && overlap(candidate, box) > (away ? overlap(candidate, away) : 0)) return false;
          // Nothing but its position speaks for a box without paint.
          if (color?.(candidate).verdict === "blank" && !sameEdge(candidate, box) &&
              Math.max(overlap(candidate, box), visual ? overlap(candidate, visual) : 0) < 0.3) return false;
          const verdict = identify(candidate);
          if (color && verdict !== "same" && moved.length && !moved.some((box) => coversSameCar(box, candidate))) return false;
          return verdict === "same" ||
            (verdict !== "other" && elapsed <= 400 && sameEdge(candidate, box) && (continuous || !rivalPaint(candidate))) || mustBe(candidate) ||
            (verdict !== "other" && continuous && (candidate.confidence >= 0.35 || !rivalPaint(candidate)) && (!visual || nearby(candidate, visual) || color?.(candidate).verdict === "mine"));
        });
      }
      const knownOther = (candidate) => others.some((other) => followsBox(candidate, other));
      // Small changes at a border are normal when the car already fills the
      // frame. Only bridge a miss if the measured interior is still visible.
      const visible = visual && visual.x >= -0.08 * visual.width && visual.y >= -0.08 * visual.height &&
        visual.x + 0.92 * visual.width <= 1 && visual.y + 0.92 * visual.height <= 1;
      const split = visible && matches.length === 2 && !matches.some(knownOther) && splitDetection(matches, visual);
      const taken = identify && visual && boxes.some((other) => identify(other) === "other" && overlap(other, visual) >= 0.5);
      if (visible && !taken && (!matches.length || split)) {
        // Never refresh the detector timestamp or publish YOLO confidence from image motion.
        show("confirmed", split ? boxes.filter((item) => !matches.includes(item)) : boxes, visual);
        return observation;
      }
      if (identify) {
        const same = matches.filter((candidate) => identify(candidate) === "same");
        if (same.length) matches = same;
        if (matches.length > 1) {
          const best = closest(matches, visual ?? (canPredict ? predicted : box));
          if (matches.every((candidate) => candidate === best || duplicates(candidate, best))) matches = [best];
        }
      }
      const [match] = matches;
      if (match) {
        const seenOther = observation.candidates.some((other) =>
          other !== returning && !duplicates(other, box) && followsBox(match, other));
        const conflict = matches.length > 1 ||
          ((knownOther(match) || seenOther) && !(identify && (identify(match) === "same" || mustBe(match))));
        if (!conflict) lock(match, boxes, now, look);
        else if (identify) show("recovering", boxes);
        else lose(boxes);
        return observation;
      }
      if (found) {
        lock(found, boxes, now, look);
        return observation;
      }

      const arrivals = observation.state === "recovering" && resembles
        ? boxes.filter((candidate) => candidate.confidence >= 0.5 && sameEdge(candidate, box, true) && resembles(candidate) &&
          (!identify || identify(candidate) === "same" || (identify(candidate) === "partial" && (!color || color(candidate).own <= 0.1)))) : [];
      const [arrival] = arrivals;
      if (arrivals.length > 1 || (arrival && knownOther(arrival))) lose(boxes);
      else if (arrival && returning && nearby(arrival, returning)) lock(arrival, boxes, now, look);
      else {
        lastMatch.returning = arrival;
        show("recovering", boxes);
      }
      return observation;
    },
  };
}
