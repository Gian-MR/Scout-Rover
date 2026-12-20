# M5 · Rover bench and observed dynamics

[Roadmap](00-master-plan.md) · [Physical test gate](10-autonomous-driving.md)

Parts list pending. Preserve the existing transmitter and operator override. Do not assume an ESP32, particular ESC, steering interface, wheel encoder, GPS or IMU until the actual inventory is known.

- [ ] Document available outputs, sensors, units, update rates, power and manufacturer-defined neutral and braking behavior. Identify what remains independently controllable on laptop or network failure.
- [ ] Add device-specific parsing under `02_backend/src/devices/` and sample normalization under `02_backend/src/telemetry/`. Use the same time and validity fields as DJI. Test simulated packet loss, sequence resets, stale data and impossible values before connecting hardware.
- [ ] Record supervised manual runs. From validated video estimate speed, curvature and observed acceleration. Compare repeated straight passes, circles and stops on each surface. Without synchronized control inputs, report observed behavior only. Do not infer maximum steering, throttle response or braking limits from arbitrary motion.
- [ ] Compare vision-only estimates with any available onboard measurements. Align coordinate frames and clocks before fusion. Test delayed readings, wheel slip, sensor dropout and conflicting heading. Add a state estimator only if it improves held-out error and calibrated uncertainty.
- [ ] Replay each vehicle's estimated parameters through the simulator. Compare predicted and measured paths over multiple horizons. Keep suggested changes separate from approved settings and preserve the previous profile.
- [ ] Before powered driving, validate independent stop, manual takeover, command expiry and reconnect behavior on a controlled bench using the actual hardware documentation. Record results for every failure mode.

**Exit** · Real and simulated telemetry are visibly distinct. Unknown channels remain unavailable. Produce a device compatibility table, a synchronized manual session and a measured error report. An unverified stop path blocks physical autonomy.
