# 2D rover simulation

Choose **2D simulation** in the Camera workspace. Draw rectangular obstacles, place a goal, and select **Run simulation** to drive using the waypoint controller. **RC vehicle setup** accepts measurements in meters, degrees, and seconds. Applied settings are saved in this browser. The initial settings are examples.

The world is 20 by 12 meters. X increases right and Y increases down. Heading is in radians, clockwise from the positive X axis. Pose is reported at the center of the vehicle. The model uses bicycle steering and a rectangular body with acceleration, braking, and reverse limits. It assumes level ground and no tire slip.

## Drive an ordered route

Choose **Add waypoint** and click each stop in order, or focus the course and use the arrow keys and Enter. **Undo waypoint** removes the last pending stop. **Set goal** replaces the route. The preview simulates every leg with the current vehicle settings. If a leg fails, the station identifies that waypoint and disables playback for the whole route. **Stop simulation** pauses the rover. Running again plans the remaining stops from the current pose.

Choose **Download scenario** before starting or while paused. The JSON includes the current pose, vehicle, world, obstacles and remaining `goals`. The single `goal` field holds the first pending stop for older clients. To play all stops from a parsed export, use the mission interface from the repository root.

```js
import { simulateMission, createPlayback } from "./simulation/mission.js";

const plan = simulateMission(config);
if (plan.outcome === "ready") {
  const playback = createPlayback(plan);
  while (playback.step().state === "running") {
    // Each step advances the simulated rover by 50 ms.
  }
} else {
  console.log(plan.failedWaypoint, plan.outcome);
}
```

The camera, photo and video views only annotate the image. The simulator never sends commands to hardware.

## Headless training interface

Import `createEnvironment` from `environment.js`. The environment runs entirely in JavaScript and shares its physics with the browser. Each call to `step` advances exactly 50 ms. Call it in a loop to train without rendering or waiting for wall-clock time.

To work on one leg with a custom controller, pass the parsed JSON to both `createEnvironment(config)` and `env.reset(config)`.

```js
import { createEnvironment } from "./simulation/environment.js";
import { DEFAULT_VEHICLE } from "./simulation/vehicle.js";

const env = createEnvironment({
  world: { width: 20, height: 12 },
  vehicle: DEFAULT_VEHICLE,
  maxSteps: 2400,
});

let observation = env.reset({
  start: { x: 4, y: 6, heading: 0 },
  goal: { x: 15, y: 8 },
  obstacles: [{ left: 8, top: 3, right: 9, bottom: 7 }],
});

const result = env.step({ steering: 0, throttle: 0.4 });
observation = result.observation;
```

- **Actions** use normalized steering and throttle from −1 to 1. Positive steering turns the rover clockwise in forward motion. Throttle selects a fraction of forward or reverse top speed. Zero commands braking.
- **Observations** include position, heading, signed speed, steering angle in radians, distance and relative bearing to the goal, and eight ranges to obstacles or walls. Ranges are measured from the center of the rover, starting straight ahead and proceeding clockwise in 45-degree increments.
- **Reward** is the progress in meters minus a small time penalty. Arrival adds 5 and a collision subtracts 5. A stopped rover within 0.30 m of the goal terminates successfully. A collision also terminates the episode. The step limit truncates it.
- **Episodes** take start, goal, and obstacle geometry on reset. Supply different valid layouts to train or evaluate generalization. The waypoint driver is a baseline. A trainer can send its own actions to the same environment.

Run the headless checks with `node --test simulation/*.test.js`. With the local station running, use `node 01_frontend/tests/waypoints.mjs` for the desktop and mobile browser checks.
