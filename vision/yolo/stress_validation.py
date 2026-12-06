"""Create MAE148 validation variants with lower detail and darker exposure."""

import argparse
from pathlib import Path
from shutil import copyfile

from PIL import Image, ImageEnhance
import yaml


def reduce_detail(image, scale):
    width, height = image.size
    small = image.resize((max(1, int(width * scale)), max(1, int(height * scale))),
                         Image.Resampling.BOX)
    return small.resize(image.size, Image.Resampling.BILINEAR)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("validation", type=Path, help="YOLO split containing images/ and labels/")
    parser.add_argument("output", type=Path, help="New directory for the stress variants")
    args = parser.parse_args()
    source = args.validation.resolve(strict=True)
    output = args.output.resolve()
    source_images = source / "images"
    source_labels = source / "labels"
    if not source_images.is_dir() or not source_labels.is_dir() or output.exists():
        parser.error("Supply a prepared YOLO split and a new output directory.")

    images = sorted(path for path in source_images.iterdir()
                    if path.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"})
    if not images:
        parser.error("No validation images found.")

    for name in ("low-detail", "low-light"):
        target = output / name
        (target / "images").mkdir(parents=True)
        (target / "labels").mkdir()
        for path in images:
            with Image.open(path) as source_image:
                image = source_image.convert("RGB")
            if name == "low-detail":
                image = reduce_detail(image, 1 / 3)
            else:
                image = ImageEnhance.Brightness(image).enhance(0.45)
            image.save(target / "images" / path.name)
            label = source_labels / path.with_suffix(".txt").name
            if label.is_file():
                copyfile(label, target / "labels" / label.name)

        # Ultralytics requires a train entry even when invoked only for validation.
        # This evaluation-only manifest intentionally points it at a missing directory.
        (target / "data.yaml").write_text(yaml.safe_dump({
            "path": str(target), "train": "no-training-images", "val": "images", "names": ["rc_car"],
        }))
        print(f"Saved {len(images)} {name} frames to {target}")


if __name__ == "__main__":
    main()
