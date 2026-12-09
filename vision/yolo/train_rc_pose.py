"""Train a six-landmark RC-car pose model from manually annotated images."""

import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory

KEYPOINTS = [
    "front_left_wheel",
    "front_right_wheel",
    "rear_left_wheel",
    "rear_right_wheel",
    "nose",
    "tail",
]
IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".webp"}


def check_split(root: Path, split: str) -> str:
    for images, labels in (
        (root / "images" / split, root / "labels" / split),
        (root / split / "images", root / split / "labels"),
    ):
        if images.is_dir() and labels.is_dir():
            break
    else:
        raise ValueError(f"{split}: expected matching images and labels folders")

    objects = 0
    for image in sorted(images.rglob("*")):
        if image.suffix.lower() not in IMAGE_SUFFIXES:
            continue
        label = (labels / image.relative_to(images)).with_suffix(".txt")
        if not label.is_file():
            raise ValueError(f"Missing annotation for {image}")
        for line_number, line in enumerate(label.read_text().splitlines(), 1):
            if not line.strip():
                continue
            try:
                fields = [float(value) for value in line.split()]
                valid = (
                    len(fields) == 5 + 3 * len(KEYPOINTS)
                    and fields[0] == 0
                    and all(0 <= v <= 1 for v in fields[1:5])
                    and min(fields[3:5]) > 0
                    and all(
                        0 <= x <= 1 and 0 <= y <= 1 and visible in (0, 1, 2)
                        for x, y, visible in zip(fields[5::3], fields[6::3], fields[7::3])
                    )
                    and any(fields[7::3])
                )
            except ValueError:
                valid = False
            if not valid:
                raise ValueError(f"{label}:{line_number}: expected one RC-car box and six valid x/y/visibility triples")
            objects += 1
    if not objects:
        raise ValueError(f"{split}: no annotated cars found")
    print(f"{split}: {objects} annotated cars")
    return images.relative_to(root).as_posix()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path, help="Exported YOLO Pose dataset directory")
    parser.add_argument("--check", action="store_true", help="Validate the dataset without starting training")
    parser.add_argument("--checkpoint", default="yolo26n-pose.pt")
    parser.add_argument("--device", default="mps")
    parser.add_argument("--epochs", type=int, default=40)
    parser.add_argument("--run", type=Path, default=Path("vision/runs/mae148-rc-pose"))
    args = parser.parse_args()

    root = args.dataset.resolve()
    config = {
        "path": str(root),
        "names": {0: "rc_car"},
        "kpt_shape": [len(KEYPOINTS), 3],
        "kpt_names": {0: KEYPOINTS},
        "flip_idx": [1, 0, 3, 2, 4, 5],
    }
    try:
        for split in ("train", "val", "test"):
            has_split = (root / "images" / split).exists() or (root / split).exists()
            if split != "test" or has_split:
                config[split] = check_split(root, split)
    except ValueError as error:
        parser.error(str(error))
    if args.check:
        return
    if args.epochs < 1 or args.run.exists():
        parser.error("Choose a positive epoch count and an unused run directory.")

    from ultralytics import YOLO

    run = args.run.resolve()
    with TemporaryDirectory(prefix="scout-rc-pose-") as directory:
        # JSON is valid YAML and lets the validation command run without ML dependencies.
        dataset_yaml = Path(directory) / "rc_pose.yaml"
        dataset_yaml.write_text(json.dumps(config))
        model = YOLO(args.checkpoint, task="pose")
        model.train(
            data=str(dataset_yaml),
            project=str(run.parent),
            name=run.name,
            device=args.device,
            epochs=args.epochs,
            imgsz=640,
            batch=8,
            workers=0,
            seed=42,
            mosaic=0.0,
        )
    print(f"Trained checkpoint: {model.trainer.best}")


if __name__ == "__main__":
    main()
