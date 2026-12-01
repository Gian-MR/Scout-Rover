export const DEFAULT_VEHICLE = Object.freeze({
  length: 0.57,
  width: 0.41,
  wheelbase: 0.37,
  maxSteering: 30,
  maxSpeed: 3,
  reverseSpeed: 1,
  acceleration: 2,
  braking: 3,
});

const limits = {
  length: [0.05, 3],
  width: [0.05, 3],
  wheelbase: [0.03, 3],
  maxSteering: [1, 65],
  maxSpeed: [0.1, 40],
  reverseSpeed: [0.1, 20],
  acceleration: [0.1, 30],
  braking: [0.1, 40],
};

export const radians = (degrees) => degrees * Math.PI / 180;
export const degrees = (angle) => angle * 180 / Math.PI;
export const wrapAngle = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function validateVehicle(vehicle) {
  for (const [key, [min, max]] of Object.entries(limits)) {
    const value = vehicle[key];
    if (!Number.isFinite(value) || value < min || value > max) {
      throw new RangeError(`Vehicle parameter ${key} must be between ${min} and ${max}.`);
    }
  }
  if (vehicle.wheelbase > vehicle.length) {
    throw new RangeError("Wheelbase must be at most the body length.");
  }
  return Object.fromEntries(Object.keys(limits).map((key) => [key, vehicle[key]]));
}

// Integrate a constant steering arc at the rear axle, then return the body center.
export function moveAlongArc(pose, distance, steering, wheelbase) {
  const heading = pose.heading;
  const turn = distance * Math.tan(steering) / wheelbase;
  const nextHeading = heading + turn;
  const half = wheelbase / 2;
  const chord = Math.abs(turn) < 1e-8 ? distance : distance * Math.sin(turn / 2) / (turn / 2);
  const midHeading = heading + turn / 2;
  return {
    x: pose.x + chord * Math.cos(midHeading) + half * (Math.cos(nextHeading) - Math.cos(heading)),
    y: pose.y + chord * Math.sin(midHeading) + half * (Math.sin(nextHeading) - Math.sin(heading)),
    heading: wrapAngle(nextHeading),
  };
}

export function driveTargets(action, vehicle) {
  const { steering, throttle } = action;
  if (!Number.isFinite(steering) || !Number.isFinite(throttle)) {
    throw new TypeError("Steering and throttle must be finite numbers.");
  }
  return {
    steering: clamp(steering, -1, 1) * radians(vehicle.maxSteering),
    speed: clamp(throttle, -1, 1) * (throttle < 0 ? vehicle.reverseSpeed : vehicle.maxSpeed),
  };
}
