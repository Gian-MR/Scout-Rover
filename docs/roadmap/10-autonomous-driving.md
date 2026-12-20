# M6 · Supervised navigation

[Roadmap](00-master-plan.md) · Depends on the [phone gate](11-testing-and-benchmarks.md), [rover bench](09-rover-integration.md) and validation of whichever camera is used.

Start with the existing waypoint controller. Evaluate pure pursuit or a steering-aware alternative only against recorded failures. Keep learned driving in optional local simulation research. No training dependency for the planned demonstration.

## Release sequence

- [ ] **Shadow mode.** During manual driving, log proposed steering, speed, predicted footprint, route revision and stop reasons. Keep outputs disconnected. Compare timing and lateral error against measured motion.
- [ ] **Failure handling.** Specify disarmed, ready, running, stopping and fault states. Require explicit operator action after a fault. Test stale vision, a wrong vehicle, loss of scale, clock jumps, lost communications and process termination. Verify actual stopping behavior independently of UI state.
- [ ] **Controlled course.** Only after manual override and onboard command expiry pass, use low-speed trials on private clear ground with soft barriers and an operator able to intervene. Establish stopping distance and latency distributions for the actual surface and speed. Do not use people as test obstacles.
- [ ] **Clearance rule.** Reserve space for movement during measured end-to-end delay, measured braking distance, localization error and uncertainty in obstacle position. Reject routes with insufficient margin. Re-evaluate on speed, surface, visibility or network changes.
- [ ] **Occlusion.** Initially stop on lost localization. Test estimated motion during occlusion in simulation. Future onboard fusion needs independent validation before allowing physical movement without visual confirmation.
- [ ] **Navigation.** Test a single goal, ordered waypoints, a blocked route and a changed obstacle. Log each intervention. Repeat at least ten trials per validated setup. A contact or missed stop blocks progression regardless of completion rate.

[PX4's failsafe documentation](https://docs.px4.io/main/en/config/safety) provides examples of independent loss conditions and timeouts. It does not establish this rover's braking behavior. Final limits depend on the vehicle and its manuals.

**Exit** · Review measured results and unresolved risks before expanding speed, terrain or autonomy. Drone follow requires a separate evaluation. No autonomous aircraft control is authorized by this plan.
