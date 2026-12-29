"""Extract yellow Losi tire candidates from the same upright frames as benchmark_motion.py."""
import argparse
from base64 import b64encode
import json
from pathlib import Path
import subprocess

import cv2


def crops(image, boxes):
    for x, y, right, bottom in boxes:
        x, y, right, bottom = map(round, (x, y, right, bottom))
        if x < 0 or y < 0 or right > image.shape[1] or bottom > image.shape[0]:
            raise ValueError("Invalid car box")
        w, h = right - x, bottom - y
        if min(w, h) < 36:
            continue
        scale = min(1, 160 / max(w, h))
        width, height = round(w * scale), round(h * scale)
        crop = cv2.resize(image[y:bottom, x:right], (width, height), interpolation=cv2.INTER_AREA)
        rgba = cv2.cvtColor(crop, cv2.COLOR_BGR2RGBA)
        yield dict(box=[x, y, right, bottom], width=width, height=height, data=b64encode(rgba).decode())


def frames(clip, motion):
    capture = cv2.VideoCapture(str(clip))
    index = -1
    try:
        for row in motion["frames"]:
            frame = row["frame"]
            if type(frame) is not int or frame <= index:
                raise ValueError("Expected unique chronological samples")
            while index < frame:
                if not capture.grab():
                    raise ValueError(f"Missing frame {frame}")
                index += 1
            ok, image = capture.retrieve()
            if not ok or image.shape[:2] != (row["height"], row["width"]):
                raise ValueError(f"Check source orientation at frame {frame}")
            yield dict(frame=frame, crops=list(crops(image, row["cars"])))
    finally:
        capture.release()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("clip", type=Path)
    parser.add_argument("motion", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.output.resolve() in (args.clip.resolve(), args.motion.resolve()):
        parser.error("Choose a separate file for contact observations")
    motion = json.loads(args.motion.read_text())
    if motion.get("clip", args.clip.name) != args.clip.name:
        parser.error("Motion report belongs to a different clip")
    cv2.setNumThreads(2)
    samples = []
    script = Path(__file__).with_name("extract-contacts.js")
    with subprocess.Popen(["node", script], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as proc:
        for row in frames(args.clip, motion):
            print(json.dumps(row), file=proc.stdin, flush=True)
            samples.append(json.loads(proc.stdout.readline()))
    if proc.returncode or not samples:
        raise RuntimeError("Contact extraction failed")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps({"clip": args.clip.name, "samples": samples}, allow_nan=False))
