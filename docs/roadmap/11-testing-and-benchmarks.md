# Validation protocol and phone gate

[Roadmap](00-master-plan.md) · All new thresholds below are initial engineering targets. Publish failures and unsupported conditions.

## First capture session

1. Choose a textured floor and a driveway. Use existing seams or corners as landmarks. Measure independent distances and the parked axle locations with a tape. Keep evaluation distances out of calibration. No fiducials.
2. For each location record 20–30 seconds per case with the same phone lens. Capture a stationary camera and car, handheld movement around a parked car, a moving car with a stationary camera, both moving, and a return to the first viewpoint. Include reversing and partial occlusion.
3. Record three known vehicles from multiple sides and one unfamiliar vehicle if available. Add similar colors, crossing paths, poor light, reflections and a deliberately featureless region. Keep profile gallery images separate from evaluation footage.
4. Save originals locally with resolution, frame rate, camera orientation, surface, vehicle and available measurements. For moving position checks use measured crossing points or a synchronized independent calibrated reference view. Avoid evaluating a model against its own output.
5. Separate tuning and evaluation by entire session and location. Keep an untouched final run. If vehicle or surface diversity is missing, label results provisional. Collect sparse evaluation annotations only.

## Acceptance matrix

| Test | Proposed gate | Failure response |
|---|---|---|
| Frame identity | No stale results after seeks, source changes or delayed callbacks | Fix alignment before geometry |
| Identity | No wrong automatic presets on held-out trials, publish abstention and correct-match rates | Use generic mode or manual override |
| Parked and moving rover | Target median horizontal error ≤10 cm and 95th percentile ≤25 cm on measured flat ground, report each separately | Restrict metric mode to passing conditions |
| Heading | At least 90% of marked views within 20°, missing estimates count as misses | Withhold directional route |
| Availability | Validated pose in at least 90% of visible, independently measured samples | Report longest outage and causes |
| Map | Report barrier boundary error, return drift and unknown fraction. No route crosses an unseen cell or annotated hazard in test scenes. | Narrow supported surfaces |
| Terrain | Compare false-clear area, blocked recall, usable free area and route outcomes per surface | Keep geometry baseline if semantics do not help |
| Performance | Proposed ≥10 fresh tracking results/s and p95 age ≤200 ms during a 15-minute live run, bounded queues and no continuous memory growth | Reduce background resolution or rate |
| Phone demo | At least 9/10 simulated completions per supported course, zero contacts, every forced loss pauses routing | Retain simulation-only status |
| Offline | Cold restart after local provisioning with outside network denied, no remote inference or asset fallback | Identify missing assets and disable affected features |

For each metric include numerator, denominator, missed samples and confidence state. Count an operator correction as an intervention. Measure from capture where known, otherwise report arrival-to-display separately. Track peak memory, worker timings, thermal slowdown and frame drops with all selected features active. Profile the phone feed and ordinary files separately.

## Reproducible checks

Run from the repository root.

```sh
node --test 01_frontend/tests/*.test.mjs 01_frontend/tests/tag-geometry.mjs simulation/environment.test.js
```

The planning baseline passed 78 checks. Include new simulation test files as added. For later UI work run `npm run build` and the station browser test with its required local server. Follow the [existing recording instructions](../../README.md) for native video tests. Keep raw footage and generated diagnostics local. Publish only summary metrics, fixture IDs and model revisions.

**M4 review** · Require a complete demonstration on an ordinary recording and a real handheld phone feed. Show selection, camera compensation, map updates, three synchronized views, goal and ordered waypoint simulation, deliberate tracking loss and recovery. A demo using optional scale assistance must state that explicitly. Report unsupported terrain separately. Review this evidence before beginning DJI integration.
