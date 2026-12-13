# Rover video tracking and segmentation plan

**Goal** — Follow the selected RC car through camera movement, short detection gaps and returns at the frame edge. Keep the silhouette attached to the visible car.

**Architecture** — Keep YOLO as the source of detections and explicit selection as the source of identity. Use image evidence from the video to align the asynchronous overlays. Keep the existing Core ML endpoints, model choices and one pending mask per feed. Photos and the depth comparison must keep their exact image coordinates.

## Reproduce

- [x] Run Chrome with Playwright on the three original MOV files. Use the current working tree, including the existing wheel recovery changes, as the baseline. Keep private frames outside version control.
- [x] Compare detection sequences and live playback. In IMG_1862 check the misses around 10 and 14 seconds. In IMG_1863 inspect competing clipped boxes around 17–18 seconds. In IMG_1866 inspect both bottom-edge exits and the displaced return near 7 seconds.
- [x] Inspect both models on identical captured crops. Check tires, floor, shadows, cropped boundaries and the position of the rendered outline during fast pans.

## Implement and verify

- [x] Add regression tests in `01_frontend/tests` for reliable re-entry, actual competing cars, release, timeout and frame discontinuities. Fix identity handling in `vision/rover-tracking`.
- [x] Test measured video motion on translated and unrelated frames. Use it to align boxes, wheels and masks in `01_frontend/src/features/camera`. Hide unsupported estimates during exits.
- [x] Improve mask selection on truncated cars. Compare both models on the same crops again, checking foreground and background separately.
- [x] Replay the original files through the station with Playwright. Check the lock after each return, outline registration and source reset. Run the unit, browser and production build checks.

Avoid a global increase in the matching radius or timeout. Both would also make a different car eligible for the lock. Avoid carrying the last outline across a missing frame without visual evidence. No model training is planned from these evaluation clips.

## Results

Playwright ran the original files in Chrome at normal speed after one click per clip. Both MobileSAM and EdgeSAM-3x finished all three clips locked. In the recorded MobileSAM comparison the old tracker lost the landscape rover at 17.96 s and the fast rover at 7.47 s. The updated tracker recovered at 1.57 s and 7.10 s in the fast clip. Recovery time varies with inference speed.

| Clip | MobileSAM aligned | EdgeSAM-3x aligned |
| --- | ---: | ---: |
| IMG_1862 portrait | 19/19 | 19/19 |
| IMG_1863 landscape | 20/20 | 20/20 |
| IMG_1866 fast landscape | 14/16 | 14/16 |

These counts describe the final playback run with each model. The test checks the outline center within 35% of the reference box dimensions and 65 ms of each timestamp. A missing outline counts as a miss. In six further fast-clip runs, 12–14 of 16 positions passed. The outline stayed hidden during both full exits and briefly while confirming the displaced return near 7 s.

| Mean mask IoU | Native output | With video cleanup | Additional 12 only, before → after |
| --- | ---: | ---: | ---: |
| MobileSAM | 80.5% | 86.8% | 85.3% → 87.8% |
| EdgeSAM-3x | 88.7% | 89.7% | 89.2% → 90.1% |

The shape test uses 24 approximate hand-traced masks with fixed prompts. Twelve were used during development and twelve were marked after choosing the cleanup settings. On 36 other frames, both updated models included all 127 tire and 97 chassis points. MobileSAM excluded 143 of 144 floor points and included 25 of 31 rear-wing points. EdgeSAM excluded 141 and included 28 respectively. Some individual masks got worse, especially around the pale wing. All samples come from these three indoor recordings.

## Implementation decisions

- Keep the existing detection threshold, explicit selection and recovery timeout. Suppress near-duplicate clipped boxes. A displaced return at the same edge needs a similar appearance and a second consistent detection.
- Measure translation from small video frames and refine rotation and scale for the silhouette. Translation alone left visible errors on turns. Hide unsupported or stale masks, and clip the visible pixels at frame edges.
- Apply cleanup to the captured crop only when its background and the model support it. A fixed brightness cutoff included shadows. Keep the original model output on textured or dark surfaces. Keep photo and depth overlays in the coordinates of their captured frames.
