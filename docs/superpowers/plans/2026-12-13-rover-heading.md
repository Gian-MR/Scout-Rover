# Camera-only rover heading

Determine which end of the existing wheel skeleton points forward in the camera image. Use the current detector and camera pixels, with no new pose training or required markers. Keep the skeleton visible without an arrow when direction is unknown.

## 1. Establish the evaluation first

- [ ] Extend the 30 timestamps in `01_frontend/tests/rover-skeleton.mjs` with manually marked rear and front axle centers. The current modulo-180° test accepts a reversed car. Keep it for axis regressions. Add an independent 360° test in `01_frontend/tests/rover-heading.mjs`.
- [ ] Label additional frames at half-second intervals across each MOV, including small and partially visible cars. Flag ambiguous truth separately. Identify exits, returns and rapid turns for event review. Annotate from the original footage before seeing predictions. Store normalized points and timestamps only.
- [ ] Develop on IMG_1862, check thresholds on IMG_1863 and freeze settings before scoring IMG_1866. Run each clip from a fresh lock in chronological order, processing the intervening frames. Seeking between labels would invalidate the memory test.
- [ ] Use all 22 photos in Downloads/RC cars as independent cold starts. Mark each visible car separately, including the two-car views. Group by vehicle and distinguish repeat views from independent evidence. Keep the orange buggy and truck out of tuning. Record missing detections and missing skeletons separately.

## 2. Identify the rear from shape

- [ ] Add a pure scorer in `vision/rover-tracking/rover-heading.js`. Use the two axle midpoints as interchangeable ends. Work in pixel coordinates with local axle width and wheelbase for scale. Inspect a padded region at each end so a wing outside the wheel rectangle remains visible.
- [ ] Compare both ends for a broad, thin panel with parallel edges roughly aligned with its axle, centered across the body, and extending past or overlapping the axle in projection. Compare edge support, width and overhang. Accept dark and light panels. Check for background lines continuing outside the car, bumper lookalikes, glare, clipping and low resolution. Use the existing mask as optional support when available.
- [ ] Require strong evidence and a clear lead over the opposite end. Return unknown on ties or weak evidence. Never assume a white wing, yellow hood or forward travel. Check the base skeleton on the other cars first, since incorrect axle pairing limits every later step.

## 3. Maintain orientation per tracked car

- [ ] In `01_frontend/src/features/camera/car-tracking.js`, associate both possible axle assignments with the previous tracked endpoints after motion compensation. Follow the current axis through turns. Use recent agreement to initialize direction and repeated strong evidence to correct it. Avoid counting repeated renders of the same detection as observations.
- [ ] Start with a 0.5 s maximum hold for missing wing evidence while the skeleton remains consistent. Tune on development footage. Hide the arrow on unreliable geometry, implausible jumps or conflicting evidence. Clear on identity loss, release, seek, source change or new selection. Require fresh evidence on uncertain re-entry.
- [ ] In `car-overlay.js`, draw a short arrow from the center toward the front. Log direct, remembered and unknown states. Unit-test swapped wheel ordering, reversing, camera pans, gradual 180° turns, wrong initial guesses, dropouts and identity changes.

## 4. Compare versions and decide

- [ ] Run wing only, then wing plus memory on identical inputs. Compare labeled crops with full playback to isolate detector and tracking failures. Review every wrong-end prediction and save example timestamps.
- [ ] For each clip and vehicle report correct, wrong and unknown counts. End accuracy = correct / answered. Coverage = answered / all scorable observations, including missed detections. Also report correct / all scorable observations, median wrapped heading error, false 180° flips, longest wrong streak, time to first correct lock and recovery after return. List unscorable frames separately. Compare processing time with skeleton alone.
- [ ] Proposed video targets per clip are at least 95% correct ends when answered, at least 85% coverage and zero sustained wrong-end episodes of 0.5 s or longer. Review consecutive frames around suspected errors. Report actual counts even if targets fail. Treat photos as a separate generalization check. They cannot validate memory on another car.
- [ ] If wingless cars often remain unknown, trial steering only on visible front-steering vehicles. Measure tire direction relative to the chassis across frames, require coordinated changes on one axle and a stable opposite axle. Abstain on straight wheels or uncertain views. Compare against wing plus memory before enabling. For visually symmetric cars, offer a one-time front click per lock as a separate assisted mode, excluded from automatic accuracy.
