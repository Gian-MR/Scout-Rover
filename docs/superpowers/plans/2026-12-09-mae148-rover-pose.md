# MAE148 rover pose implementation plan

**Goal.** Improve six-landmark localization and measure the new checkpoint against the 12-epoch run.

**Architecture.** Keep full-frame YOLO26 Pose and make pretrained Small, pretrained Nano, and a warm start from the previous Nano checkpoint selectable in `vision/yolo/notebooks/rover-pose-mae148.ipynb`. Use the existing CVAT join and photo-group split, the detector experiment's reduced-detail preprocessing, and Ultralytics' label-aware geometry. Select the checkpoint by pose mAP50–95. Evaluate the candidate and historical checkpoint at 640 pixels on the same clean and degraded frames.

**Stack.** Python 3.12, Jupyter, PyTorch, Ultralytics 8.4.96, Pillow.

- [x] Check the baseline's validation groups, keypoint order, and saved metrics. Expect 50 images from 18 source names and six ordered landmarks.
- [x] Extend dataset preparation. Use the car class in the MAE export to find positive boxes, keep the clean validation rows comparable to the original run, and add only training-export backgrounds whose labels are empty and source names are unannotated. Use `reduce_detail(image, scale)` from `vision/yolo/tools/stress_validation.py` to reduce detail on a seeded subset of training images without moving landmarks. Stage clean, low-detail, and low-light validation manifests separately from the training data.
- [x] Configure the selectable YOLO26 Pose size, a bounded AdamW schedule with warmup, cosine decay and early stopping, and moderate rotation, translation, scale, HSV and horizontal mirroring. Keep the wheel flip mapping and disable synthetic object mixing. Specialize `PoseMetrics.fitness` to return `self.pose.map` so early stopping and the saved best checkpoint follow the target metric.
- [x] Run the notebook with the local images and MPS. Check the new clean validation rows against the original dataset, verify that stress and background routing preserve labels and group isolation, and compare the baseline and candidate with the same evaluation options. Report the run length and any difference between the tested and default schedules.

## Benchmark

The clean validation images and all positive label rows matched the previous run byte for byte. The new training split contained 595 positive images and 12 backgrounds. Training preprocessing reduced detail on 178 positive images while preserving a clean variant for each source. Both stress sets reused the 50 validation labels.

| Checkpoint | Clean pose mAP50–95 | Low-detail | Low-light |
| --- | ---: | ---: | ---: |
| Original Nano, 12 epochs | 0.681 | 0.645 | 0.682 |
| Small, 12 epochs from generic pose weights | 0.632 | 0.651 | 0.596 |
| Nano, 10 additional epochs from the original checkpoint | 0.698 | 0.704 | 0.685 |

Default to the warm-started Nano based on clean pose mAP50–95 and the larger gain under reduced detail. Clean pose mAP50 changed from 0.847 to 0.815. The tested checkpoints used shorter schedules than the notebook's 60-epoch cap. An independent recording remains necessary to measure transfer beyond these photos.
