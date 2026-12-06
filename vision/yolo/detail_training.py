"""Replace part of a prepared MAE148 training split with lower-detail frames."""

import argparse
from pathlib import Path
from random import Random
from shutil import copyfile

from PIL import Image
import yaml

from stress_validation import reduce_detail


def link_or_copy(source, destination):
    try:
        destination.hardlink_to(source)
    except OSError:
        copyfile(source, destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("data", type=Path, help="Prepared one-class YOLO YAML")
    parser.add_argument("output", type=Path, help="New directory for the fine-tuning dataset")
    args = parser.parse_args()
    manifest = args.data.resolve(strict=True)
    config = yaml.safe_load(manifest.read_text())
    source_root = (manifest.parent / config.get("path", ".")).resolve()
    source_images = source_root / config["train"]
    source_labels = source_images.parent / "labels"
    output = args.output.resolve()
    if source_images.name != "images" or not source_labels.is_dir() or output.exists():
        parser.error("Supply a prepared YOLO training split and a new output directory.")

    images = sorted(path for path in source_images.iterdir()
                    if path.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"})
    if not images:
        parser.error("No prepared YOLO training images found.")
    random = Random(42)
    lower_detail = set(random.sample(images, round(len(images) * 0.35)))
    (output / "images").mkdir(parents=True)
    (output / "labels").mkdir()
    for path in images:
        destination = output / "images" / path.name
        if path in lower_detail:
            with Image.open(path) as image:
                reduce_detail(image.convert("RGB"), random.uniform(0.32, 0.65)).save(destination)
        else:
            link_or_copy(path, destination)
        label = source_labels / path.with_suffix(".txt").name
        if label.is_file():
            link_or_copy(label, output / "labels" / label.name)

    for split in ("val", "test"):
        if split in config:
            config[split] = str(source_root / config[split])
    config.update(path=str(output), train="images")
    (output / "data.yaml").write_text(yaml.safe_dump(config))
    print(f"Reduced detail in {len(lower_detail)}/{len(images)} training frames: {output / 'data.yaml'}")


if __name__ == "__main__":
    main()
