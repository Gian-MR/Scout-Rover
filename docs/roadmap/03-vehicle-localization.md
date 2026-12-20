# M1–M2 · Selected vehicle and ground position

[Roadmap](00-master-plan.md) · [Camera motion](04-camera-motion-and-slam.md)

**Question** · Can we keep the selected car's identity, physical center and front direction separate when one becomes uncertain?

## Identity before geometry

- [ ] Add `01_frontend/tests/vehicle-profile.test.mjs`. Cover two similar paint schemes, crossing vehicles, partial views, a fourth unknown car and a changed shell. Selecting A must never apply B's dimensions silently.
- [ ] Add `vision/rover-tracking/vehicle-profile.js` beside replay selection. Store three optional local profiles with reference views, measured wheelbase, axle track, wheel radius, body dimensions and uncertainty. Keep clearance, steering, acceleration, braking and surface limits optional. Simulator defaults are not measurements.
- [ ] Compare masked color and shape retrieval against frozen visual embeddings from [DINOv2](https://github.com/facebookresearch/dinov2). Compare multiple views after selection. Require agreement across views and separation from the runner-up. Tune thresholds on development clips only. Benchmark wrong assignments and abstentions separately.
- [ ] Show the automatic match, allow override and retain generic tracking if uncertain. Clear profile-derived scale on identity loss or override. Distinguish visually similar cars with identical bodies by asking the operator when necessary.

## Pose from visible evidence

- [ ] Build `vision/rover-tracking/ground-pose.js` and `01_frontend/tests/ground-pose.test.mjs`. Start with synthetic calibrated views of known wheel locations. Test rotation, reversing, wheel occlusion and mirrored front/rear hypotheses.
- [ ] Estimate tire contact candidates near the bottoms of individual wheel regions using local geometry and mask boundaries. Reject shadow edges and hidden contacts. Compare with a known wheel radius correction when available. Project supported contacts to the ground, then take the midpoint between axle midpoints. Never project the roof or box center as a ground contact.
- [ ] Fit a rigid footprint when enough contacts agree. Use wing evidence to orient the axle pair. With ambiguous front direction retain the undirected axis and withhold directional commands. Compute velocity from timestamped ground positions after camera compensation. Reversing changes velocity direction without swapping the front.
- [ ] For an unknown car, estimate a footprint only in a validated metric scene. Until dimensions are bounded, show position evidence and withhold clearance claims. Record the effect of removing masks, skeleton and depth one at a time.

**Exit** · Show a selected vehicle, profile source, observed or predicted state and uncertainty. Report position and heading against measurements on unseen clips. Preserve the generic fallback even if all preset tests pass.
