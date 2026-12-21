"""Offline DINOv2-S/14 baseline for the exact pairs from profile-benchmark.mjs."""
import hashlib
import json
from pathlib import Path
from time import perf_counter

import cv2
import numpy as np
import onnxruntime as ort


def embed(session, image):
    rgb = cv2.cvtColor(image[16:240, 16:240], cv2.COLOR_BGR2RGB)
    pixels = (rgb / 255.0 - [0.485, 0.456, 0.406]) / [0.229, 0.224, 0.225]
    features = session.run(None, {"pixel_values": pixels.transpose(2, 0, 1)[None].astype(np.float32)})[0][0, 0]
    return features / np.linalg.norm(features)


def retrieve(index, gallery, vectors):
    if index not in vectors:
        return None
    scores = {}
    for name, refs in gallery.items():
        if len(refs) >= 2:
            scores[name] = max((float(vectors[index] @ vectors[j]), j) for j in refs)
    ranked = sorted(scores, key=scores.get, reverse=True)
    if not ranked:
        return None
    name = ranked[0]
    score, ref = scores[name]
    if score < 0.75 or (len(ranked) > 1 and score - scores[ranked[1]][0] < 0.08):
        return None
    return name, ref


def main():
    root = Path("test-results/profiles")
    data = json.loads((root / "views.json").read_text())
    views = data["views"]
    model = root / "dinov2-small.onnx"
    if hashlib.sha256(model.read_bytes()).hexdigest() != "83141175ec78b4ff9a2bb58a4c7c264ba0054d1c2e122e5a8114b79a8d4179ea":
        raise ValueError("Expected the pinned DINOv2 small ONNX export")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    session = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
    start = perf_counter()
    vectors = {i: embed(session, cv2.imread(str(root / f"{i}.png"))) for i, v in enumerate(views) if v["masked"]}
    print("Mean ms per view including decode", round((perf_counter() - start) * 1000 / len(vectors), 1))
    totals = {}
    for trial in data["trials"]:
        a, b = trial["query"]
        excluded = {views[a]["photo"], views[b]["photo"]}
        expected = trial["expected"]
        gallery = {}
        for i, v in enumerate(views):
            if v["photo"] in excluded or i not in vectors or (expected is None and v["car"] == views[a]["car"]):
                continue
            refs = gallery.setdefault(v["car"], [])
            if len(refs) < 8:
                refs.append(i)
        first = retrieve(a, gallery, vectors)
        second = retrieve(b, gallery, vectors)
        result = None
        if first and second and first[0] == second[0] and first[1] != second[1]:
            result = first[0]
        counts = totals.setdefault(expected or "unknown", {"matched": 0, "wrong": 0, "abstained": 0})
        counts["abstained" if result is None else "matched" if result == expected else "wrong"] += 1
    print(json.dumps(totals))


if __name__ == "__main__":
    main()
