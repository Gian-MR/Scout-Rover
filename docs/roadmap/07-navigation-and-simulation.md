# M4 · Drive a simulated copy through a phone recording

[Roadmap](00-master-plan.md) · [Acceptance tests](11-testing-and-benchmarks.md)

**Operator flow** · Select the car in Vision. Watch Mapping update as the phone moves. Click a visible patch of ground or set ordered waypoints. Preview the route and possible turns. Freeze the current revision in Simulation, run the copy and compare the result with the camera view. Mission remains read-only for real vehicles during this phase.

## Work in order

- [ ] Add `simulation/map-scenario.js` and `simulation/map-scenario.test.js`. Crop a validated revision to surveyed bounds of the observed area, convert axes and bundle the vehicle, pose, goals and excluded geometry. Test negative coordinates, scales, stale revisions and exact round trips. Start by merging blocked and unknown cells into conservative rectangles. Keep dynamic tracks separate.
- [ ] Reuse `simulation/environment.js` and `simulation/waypoint-driver.js` as the reference. Compare current breadth-first search with weighted A* using the same cost map. Test a longer paved route against a short rough route. Check the direct-line shortcut and smoothing too, so neither bypasses cost or clearance.
- [ ] Validate segments against the swept vehicle footprint, position uncertainty and steering limits. Apply footprint inflation once. If feasible paths are missed on tight turns, compare a heading-aware search such as Hybrid A*. Do not execute a geometric shortcut that the steering model cannot follow.
- [ ] Support a single goal as a one-element waypoint list. Preserve waypoint order and arrival heading between legs. For an unreachable leg, identify the failed waypoint and halt. Never skip it silently.
- [ ] Roll out bounded steering and speed choices using `simulation/vehicle.js`. Show reachable trajectories and reject those entering uncertain or occupied space. In a separate live simulation mode, invalidate stale routes on map changes and test obstacle crossings, blocked corridors and pause/resume.
- [ ] Extend `01_frontend/src/features/mission/mission.js` with shared selection and goal state for Vision, Mapping, Simulation and Mission. Synchronize camera, 2D and lightweight 3D views by revision. Add keyboard waypoint placement, undo, focus indicators and text explanations for unavailable routes. Distinguish observed car, predicted position and simulated copy.
- [ ] Add browser scenarios to `01_frontend/tests/station.mjs` for a clicked goal, ordered route, click above the horizon, unresolved scale and a moving camera. Retest demo mode, photos and replay marks.

**Exit** · Run the phone gate. Frozen simulation must be repeatable when the live feed changes. It predicts a hypothetical trajectory, never edits the recorded path or sends commands.
