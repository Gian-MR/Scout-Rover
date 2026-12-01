# 2D rover simulation

Choose **2D simulation** in the Camera workspace. Draw rectangular obstacles, place a goal, and select **Run simulation** to drive using the waypoint controller. **RC vehicle setup** accepts measurements in meters, degrees, and seconds. Applied settings are saved in this browser. The initial settings are examples.

The world is 20 by 12 meters. X increases right and Y increases down. Heading is in radians, clockwise from the positive X axis. Pose is reported at the center of the vehicle. The model uses bicycle steering and a rectangular body with acceleration, braking, and reverse limits. It assumes level ground and no tire slip.

## Headless training interface

Import `createEnvironment` from `environment.js`. The environment runs entirely in JavaScript and shares its physics with the browser. Each call to `step` advances exactly 50 ms. Call it in a loop to train without rendering or waiting for wall-clock time.

To use a course drawn in the browser, place a goal and choose **Download scenario**. The JSON bundles the world, applied vehicle settings, current rover pose, goal, and obstacle geometry. Pass the parsed JSON to both `createEnvironment(config)` and `env.reset(config)`.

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

Run the headless checks with `node --test simulation/environment.test.js`.
