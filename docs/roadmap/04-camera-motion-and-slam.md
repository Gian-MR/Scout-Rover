# M2 · Separate camera motion from rover motion

[Roadmap](00-master-plan.md) · [Research sources](12-research-and-references.md)

A single RGB view can depict a small nearby object and a larger distant one identically. With ordinary monocular motion, reconstruction can still have an unknown global scale. A learned depth estimate supplies a prior with possible bias. Treat scale as an explicit state.

## Experiments in order

1. **Flat ground baseline.** Start with textured pavement or flooring. Lock lens and zoom where possible. Record crop, stabilization, orientation and lens changes. Use available intrinsics or an optional offline camera calibration. Compare manual ground-region selection with automated ground filtering. No tags on the car or course.
2. **Camera-only motion.** Track background corners with optical flow and compare ORB matching. Exclude expanded masks for every car, people, sky and vertical surfaces. Fit a robust ground homography with RANSAC. Check inlier count, spatial spread, residuals and agreement on withheld landmarks. A homography to the first image stabilizes pixels. Obtaining a top-down Euclidean map also requires ground rectification.
3. **Recover scale.** Compare a known ground rectangle selected on natural features, a measured car footprint with reliable correspondences and pretrained metric depth on calibrated rays. Four non-collinear known planar coordinates can establish a metric homography. One wheelbase alone cannot rectify arbitrary perspective. Use independent distances to check each estimate and detect drift.
4. **General handheld motion.** Where planar tracking fails, benchmark monocular ORB-SLAM3 on the same clips. Compare loss, recovery, drift, CPU cost and licensing burden. Estimate a local ground surface from static geometry. Pure rotation, weak texture and insufficient baseline should yield uncertainty. Use a new map segment if alignment fails.
5. **Revisit.** Match static keyframes when revisiting the first area. Validate alignment on unused features. Correct poses and replay affected map contributions together. Avoid a second copy of the same barrier.

## Proposed tasks

- [ ] Create `vision/mapping/benchmark_motion.py` for local offline comparisons. Export frame IDs, transform direction, inlier coverage, metric source, residuals, failure reason and timing.
- [ ] Create `vision/mapping/projection.js` with source-pixel to ground and inverse projection. Test horizon rays, behind-camera points, synthetic projective warps and round trips in `01_frontend/tests/projection.test.mjs`.
- [ ] Distinguish **unscaled**, **estimated**, **validated** and **lost**. Keep a relative preview when possible. Only validated scale enables metric planning. Reject inconsistent scale sources instead of averaging away disagreement.
- [ ] Run parked, moving, simultaneous-motion and return-to-start tests. Compare unassisted RGB, profile-assisted and optionally calibrated modes separately. If only the calibrated mode passes, identify the demo accordingly and retain marker-free generic tracking.

**Decision** · Keep the cheapest method meeting the [phone gate](11-testing-and-benchmarks.md) for each supported surface. A flat-ground result does not qualify sloped terrain. Reinitialize on unmodeled lens change or tracking discontinuity.
