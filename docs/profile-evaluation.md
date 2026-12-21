# Vehicle profile experiment

Development data comprises 24 marked appearances across 22 photographs. The 13 yellow, five orange and six truck appearances are reused in pairs. Each pair excludes both original photographs from the reference gallery, including any other cars in those photos. Another pass removes the entire queried vehicle from the gallery. This simulates an unknown. It does not supply an independently recorded fourth car.

The station takes a local MAE148 detection selected by the labeled center and a MobileSAM mask. All 24 views yielded descriptors. The first color histogram and silhouette distance identified 39 of 103 known pairs, all yellow. To reduce the influence of dark tires shared by both black shells, the revised version uses Hellinger distance on color and a lower weight for silhouette area. Each classifier requires two different reference matches. The station also rejects duplicate viewpoints, clipped crops and weak margins.

| Query | Pairs | Correct assignments | Wrong | Generic |
| --- | ---: | ---: | ---: | ---: |
| Yellow | 78 | 38 | 0 | 40 |
| Orange | 10 | 6 | 0 | 4 |
| Truck | 15 | 6 | 0 | 9 |
| Withheld identity | 103 | 0 | 0 | 103 |

The optional frozen DINOv2-S/14 CPU baseline used the same masked crops and query exclusions. It matched 19 yellow pairs, none of the orange or truck pairs, and made no wrong assignments. Mean inference including crop decoding was 26.4 ms. This exploratory comparison uses a fixed cosine threshold of 0.75 and 0.08 separation. It uses up to eight references without the color method's duplicate filter. It does not establish which model generalizes better. No embeddings run in the station.

These are overlapping, same-session development pairs. Thresholds were refined on the photographs. Keep manual override and generic tracking. A held-out session with all three vehicles and an actual unknown, repeated crossings and changed shells is still required.

## Reproduce locally

With the Vite development server running and the models prepared, run the following from the repository root. Images and generated descriptors stay under the ignored test results directory.

```sh
node 01_frontend/tests/profile-benchmark.mjs "$HOME/Downloads/Scout Assets"
```

For the optional comparison, place [this pinned DINOv2 export](https://huggingface.co/Xenova/dinov2-small/resolve/c2bb04a51fab207c420665f1946016107bffc701/onnx/model.onnx) at `test-results/profiles/dinov2-small.onnx`. The script verifies its checksum. Run `uv run --no-project --python 3.12 --with opencv-python-headless --with onnxruntime python vision/rover-tracking/benchmark_profiles.py`. It uses a 224-pixel center crop, RGB normalization and the unit-length class token. Experiment files are local only.
