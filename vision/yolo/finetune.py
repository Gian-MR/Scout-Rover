"""Fine-tune a YOLO26 checkpoint and verify its browser-compatible ONNX export."""

import argparse
from pathlib import Path

import onnxruntime as ort
from ultralytics import YOLO


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("--data", type=Path, required=True, help="One-class YOLO dataset YAML")
    parser.add_argument("--run", type=Path, required=True, help="New output directory")
    parser.add_argument("--device", required=True, help="mps for a Mac GPU or 0 for CUDA")
    parser.add_argument("--epochs", type=int, default=12)
    parser.add_argument("--augmentation", choices=("light", "zoom"), required=True)
    args = parser.parse_args()

    checkpoint = args.checkpoint.resolve(strict=True)
    dataset = args.data.resolve(strict=True)
    run = args.run.resolve()
    if args.epochs < 1 or run.exists():
        parser.error("Set a positive epoch count and choose a run directory that does not exist.")

    if args.augmentation == "light":
        augmentation = {"degrees": 8, "translate": 0.04, "scale": 0.12, "hsv_s": 0.20, "hsv_v": 0.15}
    else:
        augmentation = {"degrees": 25, "translate": 0.10, "scale": 0.50, "hsv_s": 0.45, "hsv_v": 0.30}

    model = YOLO(str(checkpoint), task="detect")
    model.train(
        data=str(dataset),
        project=str(run.parent),
        name=run.name,
        device=args.device,
        epochs=args.epochs,
        imgsz=640,
        batch=8,
        workers=0,
        seed=42,
        optimizer="AdamW",
        lr0=0.0003,
        lrf=0.15,
        warmup_epochs=1.0,
        nms=False,
        plots=False,
        mosaic=0.0,
        **augmentation,
    )
    best = Path(model.trainer.best) # type: ignore
    export = YOLO(str(best), task="detect").export(
        format="onnx", imgsz=640, batch=1, dynamic=False, simplify=False,
        nms=False, device="cpu",
    )
    session = ort.InferenceSession(str(export), providers=["CPUExecutionProvider"])
    model_input, = session.get_inputs()
    model_output, = session.get_outputs()
    if model_input.shape != [1, 3, 640, 640] or model_input.type != "tensor(float)":
        raise ValueError(f"Unexpected ONNX input: {model_input.shape}, {model_input.type}")
    if model_output.shape != [1, 300, 6] or model_output.type != "tensor(float)":
        raise ValueError(f"Unexpected ONNX output: {model_output.shape}, {model_output.type}")
    print(f"Exported and verified {export}", flush=True)


if __name__ == "__main__":
    main()
