# RC-car pose annotations

In CVAT, use one skeleton class named `rc_car`. Add its points in this order.

| Slot | Point | Where to click |
| --- | --- | --- |
| 1 | `front_left_wheel` | Center of the front-left hub |
| 2 | `front_right_wheel` | Center of the front-right hub |
| 3 | `rear_left_wheel` | Center of the rear-left hub |
| 4 | `rear_right_wheel` | Center of the rear-right hub |
| 5 | `nose` | Center of the leading bumper or body edge |
| 6 | `tail` | Center of the trailing bumper or body edge |

Use the car's own left and right. Keep the nose label on the same end even when a car is reversing. Mark a point missing when there is too little evidence to place it. Use only labels you can verify by eye. The existing MAE wheel boxes can guide placement.

Upload a selected batch of MAE images to a CVAT image task or use cropped car images with some space around the wheels. Add tag-free clips or stills to later batches. Put frames from the same recording in the same split and reserve an entire car for the test set.

Export **Ultralytics YOLO Pose 1.0** with images. Verify that the exported point order matches the table. Extract it into `vision/datasets/mae148-rc-pose/` with separate `train`, `val`, and optional `test` subsets. Both `images/train` and `train/images` layouts work, with matching label folders. Each class-0 annotation has a bounding box followed by six normalized `x y visibility` triples. Use visibility 0 for missing and 2 for visible. Include an empty label file for an image intentionally containing no car.

[CVAT skeleton annotation](https://docs.cvat.ai/docs/annotation/manual-annotation/shapes/skeletons/) · [CVAT YOLO Pose export](https://docs.cvat.ai/docs/dataset_management/formats/)

Check the export, then start a training run on the Mac GPU.

```sh
python3 vision/yolo/tools/train_rc_pose.py vision/datasets/mae148-rc-pose --check
uv run --python 3.12 --with ultralytics python vision/yolo/tools/train_rc_pose.py vision/datasets/mae148-rc-pose
```
