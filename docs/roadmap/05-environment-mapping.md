# M3 · Continuous session map

[Roadmap](00-master-plan.md) · [Terrain](06-terrain-understanding.md)

Build the map as the operator moves. The demonstration can begin in a small observed patch. A complete pre-scan is unnecessary.

- [ ] Create `vision/mapping/session-map.js` and `01_frontend/tests/session-map.test.mjs`. Start with a sparse tiled 2D grid. Compare 5 cm and 10 cm cells against position error, memory and narrow-gap behavior. Cell size describes sampling, not accuracy.
- [ ] Retain observation count, last seen time, elevation range, slope estimate, static blockage, surface distribution and confidence. Maintain separate transient tracks for moving actors. Exclude the selected rover from static obstacles and background fitting. Its hidden ground remains unknown until observed.
- [ ] Project supported ground and obstacle bases. Accumulate evidence only inside the validated field of view. Occlusion behind a barrier, shiny surfaces, ambiguous ledges and missing depth leave unknown space. A clear view of a wall does not prove that the floor behind it is clear.
- [ ] Fuse compatible observations across frames, limiting repeated votes from nearly identical views. Require fresh evidence to clear a prior obstacle. Age previously seen space out of route eligibility without immediately erasing its visual history.
- [ ] Keep keyframe contributions so corrected poses can rebuild affected tiles. Reject incompatible map revisions. On loss of alignment suspend routing until relocalized. Reset on a new session.
- [ ] Derive a lightweight height mesh and obstacle volumes from the same cells. Use a point cloud only for diagnosis. Consider [Open3D integration](https://github.com/isl-org/Open3D/blob/main/docs/tutorial/t_reconstruction_system/integration.rst) only if repeatable depth and camera poses support it. Defer photorealism.

**Review cases** · Walk past a box and back, move it between visits, look away, hide a second obstacle behind it and cross a ramp. Score duplicate walls, falsely cleared cells and map drift. Single-height cells cannot resolve overhangs reliably. Mark ambiguous vertical clearance unavailable.

**Exit** · In a replay with a return pass, each static barrier has one consistent footprint, the moving rover leaves no permanent wall and unseen cells cannot be routed through. Closing the session discards the active map. Reopening a recording starts an isolated replay.
