# Rover Click-to-Lock Implementation Plan

**Goal** — Select the rover by clicking or tapping its detection, with brief automatic recovery and optional AprilTag telemetry.

**Architecture** — The camera maps clicks to the same fitted frame used to draw boxes. The existing rover association tracks the chosen YOLO detection using position, size and recent motion. AprilTag telemetry runs from the camera feed when enabled and has no input into the lock.

## Implementation

- [x] Replace tag-based selection in `vision/rover-tracking/rover-association.js` with explicit selection. On loss, keep the last match for up to 1.2 seconds from the last accepted detection. Reacquire a single nearby, size-compatible box. Require another click when multiple boxes qualify or the match could be an existing unselected car.
- [x] Connect camera clicks in `camera.js` and `mission.js` to the displayed detection. Show the selected box in green and other detections in red. Clear the lock when the frame source changes or playback seeks. Keep clicks outside detection boxes available to place goals and keep obstacle editing available.
- [x] Add a default-off telemetry toggle to the AprilTag panel. Enabling it restores the existing readouts and calibration. Draw tag-derived geometry on the selected rover only if the visible tag matches its box unambiguously.
- [x] Cover selection, recovery, timeout, ambiguity, and stale results in `rover-association.test.mjs`. Exercise selection and the telemetry toggle in `image-source.mjs`.

## Validation

Run `node --test 01_frontend/tests/rover-association.test.mjs` and `npm run build`. With Vite running on port 5173, run `STATION_URL=http://127.0.0.1:5173 node 01_frontend/tests/image-source.mjs`.

For field validation, replay clips from the intended camera height with a brief exit and return, a long exit, and two cars crossing. Watch for a green box appearing on the wrong car before tuning the recovery window.
