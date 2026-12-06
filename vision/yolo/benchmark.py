"""Compare the exported rover detectors on the same labeled YOLO splits."""

import argparse
from hashlib import file_digest
import json
from pathlib import Path
from tempfile import NamedTemporaryFile

import onnxruntime
import ultralytics
from ultralytics import YOLO


def sha256(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("models", nargs="+", type=Path, help="Exported rover ONNX models")
    parser.add_argument("--data", action="append", type=Path, required=True,
                        help="One-class YOLO YAML. Repeat to compare across datasets.")
    parser.add_argument("--split", choices=("val", "test"), default="val")
    parser.add_argument("--output", type=Path, required=True, help="Path to the JSON report")
    args = parser.parse_args()

    models = [path.resolve() for path in args.models]
    datasets = [path.resolve() for path in args.data]
    output = args.output.resolve()
    if output.suffix.lower() != ".json":
        parser.error("--output must be a .json file")
    for path in models:
        if path.suffix.lower() != ".onnx" or not path.is_file():
            parser.error(f"Expected an existing ONNX file: {path}")
    for path in datasets:
        if not path.is_file():
            parser.error(f"Dataset YAML does not exist: {path}")

    output.parent.mkdir(parents=True, exist_ok=True)
    report = {
        "split": args.split,
        "image_size": 640,
        "device": "cpu",
        "ultralytics": ultralytics.__version__,
        "onnxruntime": onnxruntime.__version__,
        "results": [],
    }
    for path in models:
        model = YOLO(str(path), task="detect")
        model_hash = sha256(path)
        for dataset in datasets:
            print(f"Evaluating {path.name} on {dataset.name} ({args.split})", flush=True)
            metrics = model.val(
                data=str(dataset), split=args.split, imgsz=640, batch=1,
                device="cpu", workers=0, nms=False, plots=False, verbose=False,
                project=str(output.parent), name="validation", exist_ok=True,
            )
            report["results"].append({
                "model": str(path),
                "model_sha256": model_hash,
                "dataset_yaml": str(dataset),
                "dataset_yaml_sha256": sha256(dataset),
                "images_with_targets": int(metrics.nt_per_image.sum()),
                "instances": int(metrics.nt_per_class.sum()),
                "precision_at_best_f1": float(metrics.box.mp),
                "recall_at_best_f1": float(metrics.box.mr),
                "map50": float(metrics.box.map50),
                "map50_95": float(metrics.box.map),
                "onnx_inference_ms_per_image": float(metrics.speed["inference"]),
            })
    with NamedTemporaryFile("w", dir=output.parent, delete=False) as stream:
        json.dump(report, stream, indent=2, allow_nan=False)
        stream.write("\n")
        temporary_path = Path(stream.name)
    temporary_path.replace(output)
    print(f"Saved benchmark to {output}")


if __name__ == "__main__":
    main()
