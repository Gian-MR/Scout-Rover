# Scout & Rover engineering roadmap

Planning baseline · 20 December 2026 · [Current capabilities](01-current-state.md) · [Research](12-research-and-references.md)

**First demonstration.** Film the car with a moving phone. Select it once, walk around it and see the car stay put on the map until it actually moves. Drive it manually around a barrier. Pause, click a goal or place ordered waypoints and watch a simulated copy drive a feasible route through the observed space. Where evidence runs out, show why the route ends.

The first experiment is deliberately smaller. Film a parked car while walking sideways. Compare its apparent motion in pixels with its estimated motion on the ground. If the parked car drifts, fix camera tracking before optimizing terrain AI.

## Scope agreed in the interview

- Process ordinary phone video and local live feeds on the M5 Pro with 48 GiB. No phone app, AprilTag dependency, cloud compute or custom training planned. Use existing weights and local evaluation data.
- Work toward any RC car. Detect all visible candidates, let the operator select one, auto-match one of three optional profiles and abstain on ambiguous matches. Give new cars a generic mode.
- Build the map continuously during a session. Retain areas outside the view with age and confidence. Start fresh next session. Optional recordings support debugging and simulation, without automatic place recognition across visits.
- Support indoor floors, pavement and off-road terrain in stages. Favor navigation geometry over visual realism. A single operator controls one selected rover.
- Investigate DJI connectivity now. Defer the actual integration and follow-mode experiments until the phone workflow passes. Keep physical control separate from simulation.

## Milestones and exit evidence

| Status | Deliverable | Evidence needed to advance |
|---|---|---|
| [x] M0 | [DJI feasibility research](08-drone-integration.md) | Candidate data path, dependencies and blockers documented. Hardware unverified. |
| [ ] M1 | [Repeatable local capture](02-system-architecture.md) and [profile selection](03-vehicle-localization.md) | Offline replay, time alignment, selection and unknown-car tests |
| [ ] M2 | [Handheld localization](04-camera-motion-and-slam.md) | Parked and moving car reports with separate scale, position and direction errors |
| [ ] M3 | [Session map](05-environment-mapping.md) and [terrain](06-terrain-understanding.md) | Revisiting a barrier preserves its location. Occluded space remains unavailable. |
| [ ] M4 | [Phone navigation demonstration](07-navigation-and-simulation.md) | Synchronized views and simulated goal and waypoint trials on replay and live phone video |
| [ ] M5 | [DJI read-only bench](08-drone-integration.md) and [rover bench](09-rover-integration.md) | Timestamped real streams and measured disconnect behavior. Each device passes separately. |
| [ ] M6 | [Supervised physical navigation](10-autonomous-driving.md) | Independent stop tests precede closed-course driving. Follow mode remains separate. |

[Benchmark protocol](11-testing-and-benchmarks.md) defines the phone gate. Numerical thresholds are proposed experiments. They do not certify physical operation. Advance by evidence, without calendar promises dependent on parts.

## How to manage the work

Keep design decisions, interfaces, alternatives and results in these Markdown files. Use one [GitHub milestone](https://docs.github.com/en/issues/using-labels-and-milestones-to-track-work/creating-and-editing-milestones-for-issues-and-pull-requests) per outcome above and one issue per independently testable deliverable. Start with M1. Open later work when the preceding experiment resolves its uncertainties. Avoid copying every checkbox into GitHub.

| Proposed first issues | Done when | Depends on |
|---|---|---|
| Replay a frame with all observations on one clock | Seek, loop, delayed inference and source-switch fixtures pass | Existing replay |
| Run the station with external networking disabled | Cache and missing-model cases documented for native and browser paths | Existing loaders |
| Match the selected car to a local profile | Three profiles plus unknowns scored on unseen clips | Frame identity, reference photos |
| Capture the parked-car benchmark | Measured distances, camera-only and rover-only clips available locally | Capture protocol |

Each issue links to a section here and records inputs, failure case, expected result and evidence. Keep private footage local. Close with a test report and commit reference. Update milestone checkboxes here only at review. No GitHub objects created during planning.

For future implementation use the executing-plans workflow per milestone. Start each behavior with a failing fixture, run the smallest check, implement, rerun the regression suite and group each change with its tests. Proposed paths below describe future work. Existing code stays unchanged during planning.
