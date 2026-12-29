# Local mapping experiments

The tools here run on local recordings and supplied observations. The station’s camera tracker still works in image space. Keep original footage and generated reports under a private directory such as `test-results/`. These experiments have no physical command output.

## Compare camera motion

Run from the repository root with the existing MAE148 ONNX model, Python 3.12, OpenCV and ONNX Runtime. The following commands use an already provisioned uv environment. Omit `--offline` only for initial package installation.

```sh
uv run --offline --no-project --python 3.12 --with opencv-python-headless --with onnxruntime python vision/mapping/test_motion.py
uv run --offline --no-project --python 3.12 --with opencv-python-headless --with onnxruntime python vision/mapping/benchmark_motion.py \
  "$HOME/Downloads/Scout Assets/IMG_1869.MOV" test-results/m1/motion-1869.json --stride 6
```

The program compares forward/backward Lucas–Kanade flow, ORB matches and flow with a second attempt using local contrast and tiled feature selection. It masks expanded car detections and the top quarter of the frame. Use `--top 0.35` to exclude a larger fraction or `--polygon '[[0.1,0.5],[0.8,0.4],[1,1],[0,1]]'` to specify a fixed ground region in normalized image coordinates. Inspect the region over the whole recording. It cannot track people or reliably distinguish shiny floors, walls or furniture.

The frame index is zero-based in the original decoder. Times are milliseconds from OpenCV. Each accepted matrix maps the upright source pixels to that segment's anchor pixels. RANSAC uses four fifths of the matches, with checks on the remainder, spatial support and the projected image boundary. Residuals use working pixels at a maximum long edge of 720 by default. Times for motion estimation exclude decoding and the separately timed car detector. A failed fit emits a reason and a null matrix. The next usable image starts a new coordinate system. A chain of accepted transforms can still drift.

## Score a surveyed flat segment

Use `node vision/mapping/evaluate-pose.js motion.json trial.json adaptive` and redirect the JSON output to a local file. The last argument can also be `flow` or `orb`. Pick a frame marked `anchor` by the selected method. Each method can restart at a different time. Use the same independently measured references for comparisons. An example trial for a synthetic 640 × 480 anchor follows.

```json
{
  "anchor": 0,
  "corners": [
    { "pixel": { "x": 120, "y": 400 }, "ground": { "x": -2, "y": 0 } },
    { "pixel": { "x": 520, "y": 400 }, "ground": { "x": 2, "y": 0 } },
    { "pixel": { "x": 520, "y": 100 }, "ground": { "x": 2, "y": 3 } },
    { "pixel": { "x": 120, "y": 100 }, "ground": { "x": -2, "y": 3 } }
  ],
  "checks": [
    { "a": { "x": 220, "y": 300 }, "b": { "x": 420, "y": 300 }, "metres": 2 },
    { "a": { "x": 320, "y": 300 }, "b": { "x": 320, "y": 200 }, "metres": 1 }
  ],
  "vehicle": { "track": 0.4, "wheelbase": 0.6 },
  "samples": [
    {
      "frame": 0, "phase": "parked", "front": 0,
      "contacts": [{ "x": 300, "y": 270 }, { "x": 340, "y": 270 },
                   { "x": 340, "y": 330 }, { "x": 300, "y": 330 }],
      "reference": { "x": 0, "y": 1, "heading": 0 }
    }
  ]
}
```

- The four correspondences must span the floor. Ground x goes right, y forward and heading clockwise from +y in radians. A single known wheelbase cannot rectify perspective.
- Supply at least two distinct distances excluded from calibration. Validation requires each error to be at most both 5% and 10 cm. Fewer checks retain an estimated state. A failed check loses scale. These provisional tests cannot establish accuracy on their own.
- Use chronological sampled frames. Contacts are visible tire-ground pixels in perimeter order, with the first pair on one axle and the next pair on the other. Set an unsupported contact to `null`. The front axle index is 0 or 1, or `null` if ambiguous. Omit the vehicle for the generic four-contact comparison. Three contacts need measured axle dimensions and validated scale.
- Use `parked`, `moving` or `return` for phase. Set `visible` to false only for independently marked occlusion. Reference positions come from survey or a separate synchronized source. A frame in a different segment stays unavailable until that anchor has its own calibration.
- A report gives separate position percentiles, missing counts by cause, longest gap in samples and heading success with missing estimates counted as misses. Hand-supplied contacts test geometry alone. A complete field evaluation also needs independent, automatically detected contacts.

Run `npm run test:unit` for projection, contact extraction, body fitting and scoring regressions. The fixture in `01_frontend/tests/pose-benchmark.test.mjs` includes a camera pan, motion, an occluded wheel, a lost transform and a new anchor.

## Replay the parked Losi on square tiles

This offline development trial uses the yellow Losi, a manually initialized square grid and an estimated focal length. It produces local JSON reports with no command output to the vehicle. Use the original 2160 × 3840 MOVs. Run from the repository root with Node 24 and the Python environment above.

```sh
scout_mapping_python() {
  uv run --offline --no-project --python 3.12 --with opencv-python-headless --with onnxruntime python "$@"
}
scout_mapping_python -m unittest discover -s vision/mapping -p 'test_*.py'
npm run test:unit
for name in 01_stationary 02_sideways 03_orbit 04_distance; do
  clip="$HOME/Downloads/Scout Assets/$name.MOV"
  stem="test-results/m2/$name"
  scout_mapping_python vision/mapping/benchmark_motion.py "$clip" "$stem.json" \
    --grid vision/mapping/fixtures/parked-grid.json &&
  scout_mapping_python vision/rover-tracking/extract_contacts.py \
    "$clip" "$stem.json" "$stem-contacts.json" &&
  node vision/mapping/evaluate-parked.js "$stem.json" "$stem-contacts.json" \
    vision/mapping/fixtures/parked-landmarks.json > "$stem-pose.json" || break
done
```

### How the grid experiment works

- The seed file gives four clockwise corners of one tile at frame zero in **working pixels** (405 × 720 here). These are initial guesses. Occluded or offscreen corners were extrapolated, particularly in the stationary clip. The shared 570 px focal length is an approximation from tile perspective. Each clip has its own origin. Match the original orientation, crop, sampling stride and resolution. For another recording, supply a fresh seed and omit the final annotations argument unless separately labeled.
- The grid method detects long lines after local contrast enhancement. It excludes the middle 64% of each car box along both dimensions when testing line midpoints. This preserves seams near the tires during closeups. Car edges, furniture and reflections can still interfere. The three comparison methods retain their original expanded masks. A robust point-to-line fit refines camera rotation and translation from a damped motion prediction. It requires support in both grid directions. A discontinuity or failed fit invalidates the seed. Fast movement can still jump a whole tile on a repetitive floor.
- Each grid row maps upright source pixels to local tile coordinates with `toGrid`. Its inverse and `vertical` lift the plane toward the camera by a height in tile units. The estimated center uses four wheel landmarks raised by 6.35 cm, rejects side lengths more than 20% from the Losi dimensions and applies the rigid fit in `ground-pose.js`. The lower tire-edge observations are available separately. The yellow hood and wing provide front evidence. Coordinates in the pose file are estimated metres with y reversed for the ground convention. A missing pose stays null.
- The landmark file maps frame numbers to integer tile coordinates and observed source pixels. These annotations are read only during scoring. The floor score excludes the seed frame. It checks consistency against the same seams visible to the estimator. Parked spread measures distance to the per-clip coordinate-wise median. Neither score checks absolute vehicle position. The camera transforms remain unscaled for other methods, and the grid estimates cannot authorize metric routing.

See the [December parked results](../../docs/local-vision-results.md#parked-losi-on-24-inch-tiles).

## Track the floor on the live camera or an uploaded video

Run `npm run dev`, or build and preview. Select a camera or video, then **Set floor grid** under Floor map. Mark one square tile, enter its side length and start. **Show outside frame** leaves room for a corner cut off by a close-up. The panel maps the yellow Losi and the camera in estimated metres from the first marked corner.

- `grid_worker.py` runs behind `/api/vision/grid` in both Vite servers, accepts loopback requests only and tracks one session at a time. A static deployment has no floor tracking.
- `floor-map.js` copies the detector's own pixels. The grid, car boxes and wheels therefore share one frame and media time. Frames that arrive while the operator marks the still image are held for up to 45 seconds, then replayed to catch up with a moving camera.
- The worker tries several upper masks on the marked frame and keeps the one with the most seam support. Steps up to 120 ms search close to the predicted seams first, so nearby reflections compete less.
- A jump over a quarter tile, a 500 ms gap or too few seams ends the run. A live camera then needs a new grid. A recording restarts when playback passes the marked frame.
- A locked car is the only one measured. Without a lock, the yellow Losi is found by paint and checked against its wheel dimensions. Other cars have no position yet.

Known limits: a sudden move of about one whole tile between samples still looks like no movement. Glare lines within about 10 working pixels of a lone far seam can pull the grid. Compare the green tile on the video with the real seams. The default focal ratio of 0.79 comes from the iPhone 1x recordings.

```sh
STATION_URL=http://127.0.0.1:5173 node 01_frontend/tests/floor-clips.mjs "$HOME/Downloads/Scout Assets"    # add 01 to 04 for one clip
STATION_URL=http://127.0.0.1:5173 node 01_frontend/tests/floor-live.mjs "$HOME/Downloads/Scout Assets"     # add --moving to calibrate in motion
STATION_URL=http://127.0.0.1:5173 node 01_frontend/tests/floor-dialog.mjs
```

Run the clip tests alone. Two at once starved video decoding and caused a gap.
