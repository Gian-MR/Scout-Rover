# MAE148 detector experiments

Three YOLO26n candidates were fine-tuned for 12 epochs each on the Mac GPU. Every run started from the same 50-epoch MAE148 checkpoint. The reduced-detail experiment resampled 379 of the 1,083 training images while retaining their labels. The validation and test images came from the existing MAE148 splits.

| Export | Validation mAP50–95 | Lower detail | Low light | Test mAP50–95 |
| --- | ---: | ---: | ---: | ---: |
| Current MAE148 baseline | 0.904 | 0.675 | 0.893 | 0.904 |
| Light augmentation | 0.913 | 0.698 | 0.899 | |
| Stronger zoom augmentation | 0.902 | 0.722 | 0.887 | |
| Reduced-detail training | 0.898 | 0.917 | 0.896 | 0.917 |

The lower-detail and low-light columns use modified copies of the same 80 validation frames. The lower-detail copy was downsampled to one-third resolution and resized back to the original dimensions. The low-light copy used 45% brightness. The MAE148 test split contains 44 frames and was previously used by the baseline notebook.

At the app's 0.10 confidence cutoff, the browser worker matched all 42 test targets with zero false boxes for both the baseline and the reduced-detail model. On lower-detail validation frames, the baseline matched 77 targets with one false box. The reduced-detail model matched 76 with zero false boxes. Matching used box IoU of at least 0.50. Raising the baseline cutoff to 0.15 removed two false boxes across the validation sets without adding a miss, and left the test count at 42 matches with zero false boxes.

The saved candidate is `models/rc-car-yolo26n-mae148-v5-detail.onnx`. It improved box placement on the lower-detail and test sets and scored slightly lower on standard validation frames. The camera worker still loads the baseline. The experiment used MAE148 data, so performance on the Scout-Rover feed remains unmeasured.

## Browser checks on difficult frames

Both exports detected all ten original frames flagged in the historical MAE148 prediction review at the worker's 0.10 cutoff. The candidate's only lower-detail validation miss was `frame_000708`, which contains an approximately 11 × 8 pixel rover. On the original frame it returned 0.103 confidence and 0.761 IoU. On the degraded frame the baseline retained a match at 0.162 confidence and 0.634 IoU.

On the lower-detail version of `frame_000511`, where the rover is partly cut off by the bottom edge, the new box improved from 0.673 to 0.886 IoU. The small side-on rover in `frame_000724` improved from 0.649 to 0.854 IoU. On the original test frame `frame_000706`, the new detector's confidence increased from 0.282 to 0.585, while IoU fell from 0.816 to 0.701.

## Reproduce the reduced-detail run

Use the one-class MAE148 dataset YAML prepared by the existing notebook and the 50-epoch checkpoint. The ONNX evaluation used Ultralytics 8.4.96 and ONNX Runtime 1.32.0.

```sh
python vision/yolo/tools/detail_training.py "$MAE148_DATA" vision/runs/mae148-detail-data
python vision/yolo/tools/finetune.py "$MAE148_CHECKPOINT" \
  --data vision/runs/mae148-detail-data/data.yaml --device mps \
  --run vision/runs/mae148-finetune-detail --augmentation light
python vision/yolo/tools/benchmark.py \
  --data "$MAE148_DATA" --output vision/runs/mae148-validation.json \
  vision/yolo/models/rc-car-yolo26n-mae148-v5.onnx \
  vision/runs/mae148-finetune-detail/weights/best.onnx
```
