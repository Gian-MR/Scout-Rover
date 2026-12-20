# M1 · Local capture and architecture

[Roadmap](00-master-plan.md) · [Validation](11-testing-and-benchmarks.md)

Keep the Vite interface, JS simulator and existing Core ML runners. Start offline experiments with local Python and OpenCV. Add a long-running worker only when a replay benchmark warrants live integration. Defer ROS 2, new native apps and model conversion until a measured bottleneck justifies them.

    Phone feed / ordinary file / later DJI feed
        → timestamped frame → selection, wheels, mask
                            → background motion, depth, terrain
        → aligned observations → rover pose + session map
        → immutable scenario → planner → simulated vehicle
        → camera overlay, map and 3D view

## Proposed contracts

| Boundary | Minimum information |
|---|---|
| Frame | session, source, epoch, sequence, media time in ms, monotonic arrival time, oriented dimensions, crop, calibration revision |
| Observation | frame identity, output-to-source transform, model version, evidence quality, completion time |
| Pose | epoch, map revision, time, position, heading or unknown, scale source, uncertainty, measured/predicted/lost |
| Map snapshot | revision, origin, resolution, scale state, cell evidence and timestamps, tracked actors |
| Scenario | snapshot ID, vehicle version, start pose, ordered goals, geometry and unknown areas |
| Device sample | device, sequence, device time if available, receive time, units, validity and connection state |

Use original oriented pixels for vision, with x right and y down. Undo display fit, letterboxing and inference resize before association. Define a local ground frame with x right, y forward on the initial map and z up. Heading is clockwise from +y in radians. For a map with bounds xmin and ymax, simulation x = x − xmin, y = ymax − y and angle = heading − π/2, wrapped. Test north and east plus the inverse mapping. Unscaled maps use arbitrary units and cannot produce metric scenarios.

## Work sequence

- [ ] Add `01_frontend/tests/frame-sync.test.mjs` for repeated timestamps, late masks, resizing, seeks and source replacement. Extend `camera/video-frame.js` and introduce `shared/protocol/frame.js`. Increment epoch on timeline jumps. Reject stale completions even if media times repeat.
- [ ] Add `01_frontend/src/features/session/recorder.js`. Default to local metadata, opt into video, overlays, raw maps, sensor data and decisions. Record model versions and dropped frames. Use bounded storage, deletion and a manifest. Replay from a known epoch or rebuild from prior observations. Never use future frames for live scores.
- [ ] Inventory every model, runtime binary, font and worker request. Prepare versioned assets locally with hashes and license notes. Verify cold restart with internet blocked and a missing asset. Show an unavailable feature without falling back to external downloads during operation.
- [ ] Prioritize tracking. Allow one running request and one replaceable pending frame per expensive worker. Measure result age. Use historical poses for delayed geometry or discard it. Preserve chronological replay for benchmark comparisons.
- [ ] Keep camera and inference services on loopback. A future paired device gateway may expose a separate authenticated LAN endpoint. Never expose the development server as the device protocol.

**Exit** · Replaying one recording twice gives the same frame associations and map inputs within declared numerical tolerances. A stalled depth worker has bounded backlog and cannot overwrite a newer pose. No session data leaves the local devices.
