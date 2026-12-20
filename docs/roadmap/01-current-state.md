# Current state at e357e6f

[Roadmap](00-master-plan.md) · [Operating instructions](../../README.md) · [Product](../../PRODUCT.md)

| Existing component | Reuse | Missing connection |
|---|---|---|
| [Camera](../../01_frontend/src/features/camera/camera.js) and [frame reader](../../01_frontend/src/features/camera/video-frame.js) | Device stream, recorded video, photos, media time | No calibrated camera trajectory or synchronized world observations |
| [Car tracking](../../01_frontend/src/features/camera/car-tracking.js) and [selection recovery](../../vision/rover-tracking/replay-selection.js) | Candidate selection, crop retries, wheel tracking and replay matching | Matching the same car across a seek does not identify a vehicle profile |
| [Wheels](../../vision/rover-tracking/rover-wheels.js), [heading](../../vision/rover-tracking/rover-heading.js) and [mask](../../01_frontend/src/features/camera/rover-mask.js) | Image landmarks, direction evidence, foreground silhouette | Wheel centers sit above the ground. Image heading changes when the camera rotates. |
| [Depth worker](../../vision/depth/depth.worker.js) and [Core ML plugin](../../vision/coreml/coreml-vision-plugin.js) | Relative depth and native inference | External model URLs, no validated metric distances |
| [Mission](../../01_frontend/src/features/mission/mission.js) | Goals, drawn barriers and route preview | Planning is gated to demo mode. Image coordinates cannot be passed directly to the simulator. |
| [Waypoint driver](../../simulation/waypoint-driver.js) and [route search](../../simulation/plan-route.js) | 0.5 m grid, breadth-first search, rectangle expansion and line shortcuts | Weighted surfaces, uncertain evidence and steering feasibility need explicit tests |
| [Simulator](../../simulation/README.md) | 50 ms steps, vehicle parameters, collision and arrival checks | Needs a frozen map revision with consistent axes and units |
| [Telemetry](../../01_frontend/src/features/telemetry/telemetry.js) | Existing panels and histories | Charts sample displayed values. Device backend, shared protocol and rover firmware contain placeholders. |

The [1869 benchmark](../rover-tracking-1869.md) recorded 1,903 confirmed locks in 1,903 samples and 61 of 64 front directions within 20° on one development clip. It did not test world position, novel vehicles or terrain. Keep the [earlier heading results](../rover-heading-results.md) as a second baseline.

The original [build plan](../../Scout%20and%20Rover%20Build%20Plan.docx) envisaged surveyed points and a rover tag. Retain the controlled course and fault tests. The interview replaces the tag requirement with marker-free operation. Independent measurements are evaluation references only unless explicitly used for optional scale calibration.

Baseline check on this Mac passed 78 automated tests. Original MOV files were absent from the README's expected Downloads paths. No new video benchmark, model inference, DJI test or field trial is claimed.
