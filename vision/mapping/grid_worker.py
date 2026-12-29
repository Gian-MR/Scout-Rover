"""Run one local floor tracker. A JSON line precedes each raw grayscale frame."""
import json
import sys

import cv2
import numpy as np

from benchmark_motion import ground_mask
from grid_motion import GridMotion


def grid_mask(shape, boxes, top):
    mask = ground_mask(shape, [], top)
    # Match benchmark_motion's inset so seams in the box margins remain visible.
    for x, y, right, bottom in boxes:
        dx, dy = 0.18 * (right - x), 0.18 * (bottom - y)
        cv2.rectangle(mask, (int(x + dx), int(y + dy)), (int(right - dx), int(bottom - dy)), 0, -1)
    return mask


# Furniture above the floor can outweigh the seams or skew the fit. Compare
# several masks on the marked tile and keep the one with the most seam support.
TOPS = (0.04, 0.1, 0.15, 0.25, 0.4)


def anchor(gray, frame):
    seed = frame["seed"]
    fits = []
    for top in ([seed["top"]] if "top" in seed else TOPS):
        tracker = GridMotion(seed["corners"], seed["focal"])
        result = tracker.update(gray, grid_mask(gray.shape, frame["boxes"], top), 0, time_ms=frame.get("timeMs"))
        fits.append((tracker, top, result))
    return max(fits, key=lambda fit: fit[2].get("support", 0))


def main():
    cv2.setNumThreads(2)
    stream = sys.stdin.buffer
    tracker = None
    active_id = None
    next_seq = 0
    for line in stream:
        frame = json.loads(line)
        if not frame:
            print(json.dumps({"state": "ready"}), flush=True)
            continue
        w, h = frame["width"], frame["height"]
        data = stream.read(w * h)
        if len(data) != w * h:
            break
        gray = np.frombuffer(data, dtype=np.uint8).reshape(h, w)
        seq = frame["seq"]
        if seq == 0:
            try:
                tracker, top, result = anchor(gray, frame)
            except ValueError as error:
                print(json.dumps({"status": 400, "state": "lost", "reason": str(error)}), flush=True)
                continue
            active_id = frame["id"]
        elif frame["id"] != active_id or seq != next_seq:
            print(json.dumps({"status": 409, "state": "lost", "reason": "unexpected grid frame"}), flush=True)
            continue
        else:
            result = tracker.update(gray, grid_mask(gray.shape, frame["boxes"], top), seq, time_ms=frame.get("timeMs"))
        next_seq = seq + 1
        print(json.dumps(result, allow_nan=False), flush=True)


if __name__ == "__main__":
    main()
