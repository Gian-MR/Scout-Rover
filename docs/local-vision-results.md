# Local vision and navigation results

21 December 2026 · M5 Pro · Chrome · Core ML

The station now records and replays observations by frame, runs from provisioned local assets and supports three optional vehicle profiles. The [roadmap](roadmap/00-master-plan.md) stays open pending independent footage. The measured ground map and phone navigation demonstration still need field validation.

## M1 capture and replay

Two 15-minute runs used a 30 Hz synthetic camera, a slightly shifting MAE148 photo (IMG_6589), and the real detector, skeleton, MobileSAM and relative-depth runners. The second run used direct RGBA detector input and updated mask scheduling.

| Measurement | Initial | Revised |
| --- | ---: | ---: |
| Fresh tracking results / presented frames | 17,524 / 26,987 | 24,807 / 26,994 |
| Fresh tracking results per second | 19.47 | 27.56 |
| Tracking age, 95th percentile | 91.5 ms | 69.8 ms |
| Depth age, 95th percentile | 176.7 ms | 106.9 ms |
| Mask age, 95th percentile | 196.8 ms | 126.1 ms |
| Peak sampled JavaScript heap | 42.38 MiB | 38.73 MiB |

The revised run had 2,187 frames without a completed tracking result and zero reported presentation gaps. Both depth and masks produced 13,341 fresh results. Times start at browser arrival. Camera transport latency and native memory remain unmeasured. Direct RGBA and PNG produced identical native detector outputs on 44 test images, including 42 with detections.

Cold browser contexts made zero external requests with native depth, browser depth and missing depth on both development and preview servers. Missing depth produced an explicit unavailable state. Session checks covered opt-in silent video, metadata review, invalid imports and deletion.

### Four original video clips and 22 photos

- Heading was within 20° on 192/207 marked video views, counting missing estimates as misses. Two estimates exceeded 20° and 13 were unavailable. No displayed direction was reversed. Still images improved from 17/24 to 19/24. The black truck accounted for all five remaining misses.
- MobileSAM aligned at 114/117 marked positions and EdgeSAM at 115/117. All misses occurred on IMG_1866. Both passed exit and return checks in separate playbacks. Recovery during fast pans was less reliable under concurrent benchmark load.
- The [profile experiment](profile-evaluation.md) identified 60/103 known photo pairs and left 43 generic. All 103 withheld-identity pairs and 435 usable unfamiliar-car pairs stayed generic. On video, 293/919 locked samples received the correct name and 626 stayed generic. With the yellow car withheld, 920/920 stayed generic. There were no incorrect assignments in these development checks. The footage was reused during tuning.

## M2 camera motion experiment

At about 10 Hz the adaptive retry recovered more tracks than optical flow alone. Each method starts a new segment after a failed fit. The frame totals include anchors and failures, so the methods can evaluate different frame pairs.

| Clip | Frames | Flow tracked | ORB tracked | Adaptive tracked | Adaptive losses | Median residual on withheld matches |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1862 | 207 | 150 | 122 | 176 | 15 | 0.40 px |
| 1863 | 206 | 169 | 127 | 189 | 8 | 0.51 px |
| 1866 | 106 | 43 | 43 | 57 | 24 | 0.81 px |
| 1869 | 317 | 78 | 42 | 158 | 79 | 0.86 px |

For IMG_1869, sampling at 20 Hz kept both ends of 224/316 shared 100 ms intervals in the same tracked segment, up from 158/316 at 10 Hz. The longest segment grew from 2.7 to 6.6 seconds. Residuals use working images with a 720 px long edge. These clips lack independent ground measurements, so position error in meters and return drift remain unknown.

## M3 and M4 simulation work

Synthetic tests cover aging and occluded cells, conflicting observations, moving obstacles, terrain costs, clearance and invalidation after a map or vehicle change. The [2D station](../simulation/README.md) checks the complete trajectory before running an ordered route. Desktop and mobile-width checks cover keyboard placement, undo, export, pause, resume and a blocked second stop. The station still uses a manually drawn course. Camera-derived terrain, synchronized phone navigation and physical control remain outside this demonstration.

## Repeat the checks

Follow the [local setup and clip commands](../README.md#prepare-for-offline-operation). With the station running, set STATION_URL to the loopback URL. The last two commands require the local MAE148 test images.

```sh
npm run test:unit
npm run test:offline
npm test
node 01_frontend/tests/session.mjs
node 01_frontend/tests/profiles.mjs
node 01_frontend/tests/waypoints.mjs
node 01_frontend/tests/yolo-transfer.mjs vision/datasets/mae148-rc-car-v5/test/images/*.jpg
node 01_frontend/tests/vision-soak.mjs vision/datasets/mae148-rc-car-v5/test/images/IMG_6589*.jpg 900 mobilesam
```

See the [motion and pose commands](../vision/mapping/README.md). Use stride 3 for IMG_1862 and stride 6 for the other recordings. Use stride 3 for the denser IMG_1869 comparison.

**Next field test.** Follow the [capture protocol](roadmap/11-testing-and-benchmarks.md). Start with a parked car and a sideways camera pass on a textured floor. Survey four ground points, reserve at least two independent distances and measure axle locations. Record a separate moving-car trial and hold out an entire session with known and unfamiliar cars for profile scoring.
