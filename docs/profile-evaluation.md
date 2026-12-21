# Vehicle profile experiment

Development data comprises 24 marked appearances across 22 photographs. The 13 yellow, five orange and six truck appearances are reused in pairs. Each pair excludes both original photographs from the reference gallery, including any other cars in those photos. Another pass removes the entire queried vehicle from the gallery. This simulates an unknown. It does not supply an independently recorded fourth car.

The station takes a local MAE148 detection selected by the labeled center and a MobileSAM mask. All 24 views yielded descriptors. The first color histogram and silhouette distance identified 39 of 103 known pairs, all yellow. To reduce the influence of dark tires shared by both black shells, the revised version uses Hellinger distance on color and a lower weight for silhouette area. Each classifier requires two different reference matches. The station also rejects duplicate viewpoints, clipped crops and weak margins. The initial Hellinger cutoff of 0.12 matched 50 pairs. After reviewing two video clips, the cutoff increases to 0.16 only when a second profile with multiple views trails the winner by at least 0.18. A single profile keeps the stricter cutoff. The minimum margin for similar profiles stays at 0.05.

| Query | Pairs | Correct assignments | Wrong | Generic |
| --- | ---: | ---: | ---: | ---: |
| Yellow | 78 | 48 | 0 | 30 |
| Orange | 10 | 6 | 0 | 4 |
| Truck | 15 | 6 | 0 | 9 |
| Withheld identity | 103 | 0 | 0 | 103 |

The optional frozen DINOv2-S/14 CPU baseline used the same masked crops and query exclusions. It matched 19 yellow pairs, none of the orange or truck pairs, and made no wrong assignments. Mean inference including crop decoding was 26.4 ms. This exploratory comparison uses a fixed cosine threshold of 0.75 and 0.08 separation. It uses up to eight references without the color method's duplicate filter. It does not establish which model generalizes better. No embeddings run in the station.

## Video and unfamiliar-car checks

Four original recordings show the yellow car. A clean Chrome context loads the photo gallery and uses the station's real MobileSAM stream. A second playback removes the yellow profile. The test samples the visible profile roughly every 80–100 ms while locked. Values vary with decoding and inference timing.

| Clip | Correct name / locked | Generic with gallery | Wrong | Generic with yellow withheld / locked |
| --- | ---: | ---: | ---: | ---: |
| IMG_1862 | 53 / 202 | 149 | 0 | 202 / 202 |
| IMG_1863 | 106 / 239 | 133 | 0 | 239 / 239 |
| IMG_1866 | 58 / 105 | 47 | 0 | 106 / 106 |
| IMG_1869 | 76 / 373 | 297 | 0 | 373 / 373 |
| **Total** | **293 / 919** | **626** | **0** | **920 / 920** |

The original cutoff named 174 of 921 locked samples and made no wrong assignments. The revision improves coverage to 31.9% on the same recordings. A masked crop can still be clipped, have insufficient appearance separation or match only one reference angle.

The local MAE148 detector test split adds unrelated vehicles outside the three profiles. Of 42 marked views in 44 files, 30 were usable for matching. All 435 different-photo combinations of those 30 stayed generic. The other 12 marked views are excluded from the pair count. The images are external to the gallery and come from the detector dataset.

These are overlapping development pairs and correlated playback samples. The photo and clip material informed thresholds. Keep manual override and generic tracking. A separate field session with all three vehicles and a fourth car, repeated crossings and changed shells is still required.

## Reproduce locally

With the Vite development server running and the models prepared, run the following from the repository root. Images and generated descriptors stay under the ignored test results directory.

```sh
assets="$HOME/Downloads/Scout Assets"
node 01_frontend/tests/profile-benchmark.mjs "$assets" vision/datasets/mae148-rc-car-v5/test
PROFILE_GALLERY=known node 01_frontend/tests/rover-video.mjs "$assets"
PROFILE_GALLERY=withheld node 01_frontend/tests/rover-video.mjs "$assets"
```

Omit the second argument to the photo benchmark when the MAE148 test set is unavailable. For the optional comparison, place [this pinned DINOv2 export](https://huggingface.co/Xenova/dinov2-small/resolve/c2bb04a51fab207c420665f1946016107bffc701/onnx/model.onnx) at `test-results/profiles/dinov2-small.onnx`. The script verifies its checksum. Run `uv run --no-project --python 3.12 --with opencv-python-headless --with onnxruntime python vision/rover-tracking/benchmark_profiles.py`. It uses a 224-pixel center crop, RGB normalization and the unit-length class token. Experiment files are local only.
