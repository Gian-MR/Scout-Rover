# M0 research and M5 bench · DJI connection

[Roadmap](00-master-plan.md) · **Finding** · A plausible read-only path exists for the Mavic 2 Pro or Zoom. Compatibility with the actual aircraft, remote, firmware and mobile device remains unverified.

## Proposed connection

    Aircraft → DJI remote → compatible Android host via controller data link
             → DJI Mobile SDK v4 callbacks and video feed
             → paired local network → Mac receiver → station

DJI [lists both variants](https://developer.dji.com/mobile-sdk/documentation/introduction/product_introduction.html). Its [Android repository](https://github.com/dji-sdk/Mobile-SDK-Android) provides a v4.18 sample. Start with that sample on a compatible host. A controller with an integrated display needs its own compatibility check. No Android host is assumed available. A future DJI-specific relay is distinct from a dedicated app for the temporary phone camera.

The [flight controller state](https://developer.dji.com/api-reference/android-api/Components/FlightController/DJIFlightController_DJIFlightControllerCurrentState.html) and [video feeder](https://developer.dji.com/api-reference/android-api/BaseClasses/DJIVideoFeeder.html) offer separate data paths. Test them separately. USB camera access alone would not establish aircraft telemetry. Direct Mac USB support is unverified.

**Local-only constraint.** DJI's [registration guidance](https://developer.dji.com/mobile-sdk/documentation/introduction/sdk-guide-sdkmanager.html) requires an app key and internet on first registration. Verify current registration availability, device activation and subsequent offline behavior before committing to this path. If even provisioning must be air-gapped, this route is blocked pending an alternative. Keep footage, mapping and inference local. Do not assume an SDK network setting from another SDK generation applies.

## Deferred bench checklist after M4

- [ ] Inventory exact aircraft variant, controller model, cable, firmware, available mobile OS and Android compatibility. Check registration before purchasing anything. If unsupported, retain recorded footage and evaluate documented export options separately. Imported logs are historical.
- [ ] With no flight or motor commands, verify product connection and identity in the official sample. Check aircraft position, altitude reference, velocity axes, attitude, battery, gimbal orientation and link status per device. Record missing fields explicitly. Indoor GPS may be unavailable.
- [ ] Specify `shared/protocol/telemetry.js` and `02_backend/src/telemetry/dji.js`. Use a versioned read-only stream over authenticated local WebSocket for telemetry. Keep video transport separate. Start with local recorded stream decoding, then compare low-latency transport with a browser-compatible local relay.
- [ ] Preserve device timestamps when available, record callback and Mac arrival times, estimate clock offset and measure video lag using visible events. Never label decoder arrival as exposure time. Interpolate only between nearby compatible samples. Distinguish aircraft orientation, gimbal orientation and camera calibration. Aircraft altitude alone does not give terrain clearance.
- [ ] Disconnect USB, interrupt LAN, freeze video, reorder samples and restart with internet blocked. Charts must show stale or missing values without substituting simulated readings. Inspect outbound traffic and document registration or runtime dependencies.
- [ ] Re-run the phone tests on recorded aerial footage with small cars and different camera angles. Verify model visibility, scale and drift before combining the drone with a rover.

**Exit** · A proposed 15-minute bench recording replays locally with stream rates, gaps, time offset uncertainty, frame age and reconnect results. Report video and telemetry pass/fail independently. No command endpoint in this milestone.

**Follow mode** · Later evaluate built-in tracking with this exact subject size and controller configuration. Test whether it coexists with the data feed. Do not assume the SDK and DJI app can share a controller or that tracking a small RC car works. Defer custom flight control to a separate decision.
