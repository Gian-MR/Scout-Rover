import { followsBox } from "./rover-association.js";
import { projectBox } from "./rover-motion.js";

// Small changes get damped. Large changes catch up without another model update.
const responseToMotion = (movement) => Math.min(1, 0.28 + movement * 3);
const blend = (previous, current, response) => previous + (current - previous) * response;

function alignWheels(points, previous) {
  let bestOffset = 0;
  let bestError = Infinity;
  // Find the closest physical wheels first. Odd shifts also swap the axle pairs.
  for (let offset = 0; offset < points.length; offset++) {
    let error = 0;
    for (let index = 0; index < points.length; index++) {
      const point = points[(index + offset) % points.length];
      error += (point.x - previous[index].x) ** 2 + (point.y - previous[index].y) ** 2;
    }
    if (error < bestError) {
      bestError = error;
      bestOffset = offset;
    }
  }
  return {
    points: points.slice(bestOffset).concat(points.slice(0, bestOffset)),
    error: bestError,
    swapsAxles: bestOffset % 2 === 1,
  };
}

export function createRoverOverlaySmoother() {
  let previous = null;
  return {
    reset() {
      previous = null;
    },
    update(observation, wheels, motion) {
      const matched = Boolean(observation.box);
      const rawBox = observation.box ?? (observation.candidates.length === 1 ? observation.candidates[0] : null);
      if (!rawBox) {
        previous = null;
        return { observation, wheels };
      }
      // Keep wheel motion in box-relative coordinates so the skeleton follows the filtered box.
      let localWheels = wheels?.map(({ x, y }) => ({
        x: (x - rawBox.x) / rawBox.width,
        y: (y - rawBox.y) / rawBox.height,
      })) ?? null;
      let box = rawBox;
      let pendingSwap = false;
      if (previous?.matched === matched && followsBox(rawBox, previous.rawBox)) {
        const last = motion ? projectBox(previous.box, motion, true) : previous.box;
        const response = responseToMotion(Math.max(
          Math.abs(rawBox.x - last.x) / rawBox.width,
          Math.abs(rawBox.y - last.y) / rawBox.height,
          Math.abs(rawBox.width - last.width) / rawBox.width,
          Math.abs(rawBox.height - last.height) / rawBox.height,
        ));
        box = {
          ...rawBox,
          x: blend(last.x, rawBox.x, response),
          y: blend(last.y, rawBox.y, response),
          width: blend(last.width, rawBox.width, response),
          height: blend(last.height, rawBox.height, response),
        };
        if (localWheels && previous.wheels) {
          const { points, error, swapsAxles } = alignWheels(localWheels, previous.wheels);
          const wheelResponse = responseToMotion(Math.sqrt(error / points.length));
          localWheels = points.map(({ x, y }, index) => ({
            x: blend(previous.wheels[index].x, x, wheelResponse),
            y: blend(previous.wheels[index].y, y, wheelResponse),
          }));
          // Ignore one noisy estimate, but let two consecutive measurements
          // correct a sideways skeleton without blending across different tires.
          if (swapsAxles && previous.pendingSwap) localWheels.push(localWheels.shift());
          else pendingSwap = swapsAxles;
        }
      }
      previous = { matched, rawBox, box, wheels: localWheels, pendingSwap };
      if (box === rawBox) return { observation, wheels };
      return {
        observation: matched ? { ...observation, box } : { ...observation, candidates: [box] },
        wheels: localWheels?.map(({ x, y }) => ({
          x: box.x + x * box.width,
          y: box.y + y * box.height,
        })) ?? null,
      };
    },
  };
}
