"""Compare local floor stabilization methods. All coordinates in JSON are oriented source pixels."""
import argparse
from collections import Counter
import json
from pathlib import Path
from time import perf_counter

import cv2
import numpy as np


def warp(points, matrix):
    return cv2.perspectiveTransform(np.asarray(points, np.float64).reshape(-1, 1, 2), matrix).reshape(-1, 2)


def ground_mask(shape, boxes, top, polygon=None):
    height, width = shape
    mask = np.zeros(shape, np.uint8)
    if polygon is not None:
        points = np.asarray(polygon, dtype=np.float64)
        if (points.ndim != 2 or points.shape[1] != 2 or len(points) < 3 or
                not np.isfinite(points).all() or np.any((points < 0) | (points > 1))):
            raise ValueError("Use at least three normalized [x, y] ground vertices")
        vertices = np.rint(points * [width - 1, height - 1]).astype(np.int32)
        if cv2.contourArea(vertices) <= 0:
            raise ValueError("The ground polygon has no usable area")
        cv2.fillPoly(mask, [vertices], 255)
    else:
        mask[int(top * height):] = 255
    for x, y, right, bottom in boxes:
        pad = max(6, int(0.12 * max(right - x, bottom - y)))
        cv2.rectangle(mask, (int(x)-pad, int(y)-pad), (int(right)+pad, int(bottom)+pad), 0, -1)
    return mask


def fit_plane(current, previous, shape):
    """Fit current -> previous using four fifths of the matches and audit the remainder."""
    info = {"matches": len(current)}
    if len(current) < 25:
        return None, {**info, "reason": "few matches"}
    if not np.isfinite(current).all() or not np.isfinite(previous).all():
        return None, {**info, "reason": "invalid correspondences"}
    keep = np.arange(len(current)) % 5 != 0
    src, dst = current[keep], previous[keep]
    matrix, mask = cv2.findHomography(src, dst, cv2.RANSAC, 2.5, maxIters=1500)
    if matrix is None or not np.isfinite(matrix).all():
        return None, {**info, "reason": "degenerate plane"}
    good = mask.ravel() != 0
    src, dst = src[good], dst[good]
    height, width = shape
    if len(src) < 4:
        return None, {**info, "reason": "weak support"}
    coverage = min(cv2.contourArea(cv2.convexHull(pts.astype(np.float32))) for pts in [src, dst]) / (height * width)
    info.update(inliers=len(src), coverage=coverage, inlierRatio=float(good.mean()))
    if len(src) < 15 or coverage < 0.08 or good.mean() < 0.55:
        return None, {**info, "reason": "weak support"}
    errors = np.linalg.norm(warp(src, matrix) - dst, axis=1)
    checks = np.linalg.norm(warp(current[~keep], matrix) - previous[~keep], axis=1)
    info.update(medianPx=float(np.median(errors)), withheld=len(checks),
                withheldMedianPx=float(np.median(checks)), withheldPass=float(np.mean(checks <= 3)))
    if np.mean(checks <= 3) < 0.65 or np.median(checks) > 2:
        return None, {**info, "reason": "withheld features disagree"}
    corners = np.array([[0., 0], [width, 0], [width, height], [0, height]])
    if np.any(corners @ matrix[2, :2] + matrix[2, 2] <= 1e-8):
        return None, {**info, "reason": "unstable projection"}
    warped = warp(corners, matrix).astype(np.float32)
    area = cv2.contourArea(warped, oriented=True) / (width * height)
    if not cv2.isContourConvex(warped) or not 0.5 <= area <= 2:
        return None, {**info, "reason": "unstable projection"}
    return matrix, info


class Motion:
    def __init__(self, method):
        self.method = method
        self.orb = cv2.ORB_create(nfeatures=1600, fastThreshold=8) if method == "orb" else None
        self.previous = None
        self.contrast = cv2.createCLAHE(clipLimit=3, tileGridSize=(8, 8)) if method == "adaptive" else None

    def matches(self, gray, mask, enhance=False):
        previous = self.previous
        if enhance:
            previous = self.contrast.apply(previous)
            gray = self.contrast.apply(gray)
        if self.orb:
            kp, desc = self.orb.detectAndCompute(previous, self.mask)
            new, other = self.orb.detectAndCompute(gray, mask)
            if desc is None or other is None or len(other) < 2:
                return [], []
            pairs = cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(desc, other, k=2)
            hits = [a for a, b in pairs if a.distance < 0.75 * b.distance]
            return (np.float32([new[m.trainIdx].pt for m in hits]),
                    np.float32([kp[m.queryIdx].pt for m in hits]))
        if enhance:
            # Limit the influence of reflections and high-contrast furniture.
            h, w = previous.shape
            cells = []
            for top in range(0, h, 96):
                for left in range(0, w, 96):
                    area = np.s_[top:top+96, left:left+96]
                    local = cv2.goodFeaturesToTrack(previous[area], 16, 0.01, 8, mask=self.mask[area])
                    if local is not None:
                        cells.append(local + np.float32([left, top]))
            pts = np.concatenate(cells) if cells else None
        else:
            pts = cv2.goodFeaturesToTrack(previous, 600, 0.006, 8, mask=self.mask)
        if pts is None:
            return [], []
        moved, ok, _ = cv2.calcOpticalFlowPyrLK(previous, gray, pts, None)
        back, valid, _ = cv2.calcOpticalFlowPyrLK(gray, previous, moved, None)
        src, dst = moved[:, 0], pts[:, 0]
        good = (ok[:, 0] & valid[:, 0]).astype(bool) & (np.linalg.norm(back[:, 0] - dst, axis=1) < 1)
        x, y = np.rint(src).astype(int).T
        h, w = gray.shape
        good &= (x >= 0) & (x < w) & (y >= 0) & (y < h)
        good &= mask[y.clip(0, h-1), x.clip(0, w-1)] > 0
        return src[good], dst[good]

    def update(self, gray, mask, index):
        start = perf_counter()
        if self.previous is None or self.previous.shape != gray.shape:
            self.anchor = index
            self.transform = np.eye(3)
            info = {"state": "anchor"}
        else:
            matrix, info = fit_plane(*self.matches(gray, mask), gray.shape)
            if matrix is None and self.contrast:
                matrix, info = fit_plane(*self.matches(gray, mask, enhance=True), gray.shape)
                info["retry"] = "local contrast"
            if matrix is not None:
                combined = self.transform @ matrix
                norm = np.max(np.abs(combined))
                if not np.isfinite(norm) or norm == 0 or np.linalg.cond(combined) > 1e12:
                    matrix = None
                    info["reason"] = "unstable segment"
                else:
                    # Projective scale is arbitrary. Keep the accumulated
                    # matrix finite without reversing the visible half-plane.
                    self.transform = combined / norm
            if matrix is None:
                self.previous = None
                return {**info, "state": "lost", "anchor": self.anchor, "toAnchor": None,
                        "ms": (perf_counter() - start) * 1000}
            info["state"] = "tracked"
        self.previous, self.mask = gray, mask
        return {**info, "anchor": self.anchor, "toAnchor": self.transform.tolist(),
                "ms": (perf_counter() - start) * 1000}


class Cars:
    def __init__(self):
        import onnxruntime as ort
        path = Path(__file__).resolve().parents[1] / "yolo/models/rc-car-yolo26n-mae148-v5.onnx"
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        self.model = ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])

    def __call__(self, image):
        h, w = image.shape[:2]
        width, height = round(w * 640 / max(w, h)), round(h * 640 / max(w, h))
        x, y = (640 - width) // 2, (640 - height) // 2
        square = np.full((640, 640, 3), 114, np.uint8)
        square[y:y+height, x:x+width] = cv2.resize(image, (width, height))
        tensor = cv2.dnn.blobFromImage(square, 1/255, swapRB=True)
        rows = self.model.run(None, {"images": tensor})[0][0]
        boxes = rows[(rows[:, 4] >= 0.1) & (rows[:, 5] == 0), :4]
        return ((boxes - [x, y, x, y]) / [width, height, width, height]).clip(0, 1) * [w, h, w, h]


def benchmark(args):
    capture = cv2.VideoCapture(str(args.clip))
    if not capture.isOpened():
        raise ValueError("Cannot open local clip")
    tracker = {name: Motion(name) for name in ("flow", "orb", "adaptive")}
    if args.grid:
        from grid_motion import GridMotion
        settings = json.loads(args.grid.read_text())
        seed = settings["clips"][args.clip.name]
        if (settings["edge"], settings["stride"]) != (args.edge, args.stride):
            raise ValueError("Check grid working resolution and sampling stride")
        tracker["grid"] = GridMotion(seed["corners"], settings["focal"])
    detector = Cars()
    frames = []
    index = -1
    while capture.grab():
        index += 1
        if index % args.stride:
            continue
        ok, image = capture.retrieve()
        if not ok:
            raise ValueError(f"Could not decode frame {index}")
        h, w = image.shape[:2]
        scale = min(1., args.edge / max(h, w))
        image = cv2.resize(image, (round(w*scale), round(h*scale)), interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        to_work = np.diag([gray.shape[1]/w, gray.shape[0]/h, 1.])
        start = perf_counter()
        boxes = detector(image)
        row = {"frame": index, "mediaMs": capture.get(cv2.CAP_PROP_POS_MSEC), "width": w, "height": h,
               "detectorMs": (perf_counter()-start)*1000}
        row["cars"] = (boxes / np.tile(to_work.diagonal()[:2], 2)).tolist()
        mask = ground_mask(gray.shape, boxes, args.top, args.polygon)
        for name, model in tracker.items():
            if name == "grid":
                if (w, h) != (settings["width"], settings["height"]):
                    raise ValueError("Grid seed does not match oriented frame size")
                # Allow seams that reach into the empty margins of a detection.
                grid_mask = ground_mask(gray.shape, [], seed["top"], args.polygon)
                for x, y, right, bottom in boxes:
                    dx, dy = 0.18*(right-x), 0.18*(bottom-y)
                    cv2.rectangle(grid_mask, (int(x+dx), int(y+dy)), (int(right-dx), int(bottom-dy)), 0, -1)
                result = model.update(gray, grid_mask, index)
                if result["toGrid"] is not None:
                    result["toGrid"] = (result["toGrid"] @ to_work).tolist()
                    result["vertical"] = (np.linalg.inv(to_work) @ result["vertical"]).tolist()
            else:
                result = model.update(gray, mask, index)
            if result["toAnchor"] is not None:
                result["toAnchor"] = (np.linalg.inv(to_work) @ result["toAnchor"] @ to_work).tolist()
            row[name] = result
        frames.append(row)
    capture.release()
    if not frames:
        raise ValueError("Empty recording")
    summary = {}
    for name in tracker:
        samples = [f[name] for f in frames]
        tracked = [r for r in samples if r["state"] == "tracked"]
        times = [r["ms"] for r in samples if r["state"] != "anchor"]
        withheld = [r["withheldMedianPx"] for r in tracked if "withheldMedianPx" in r]
        summary[name] = {
            "tracked": len(tracked), "frames": len(samples), "anchors": sum(r["state"] == "anchor" for r in samples),
            "failures": dict(Counter(r["reason"] for r in samples if r["state"] == "lost")),
            "p95Ms": float(np.percentile(times, 95)) if times else None,
            "medianWithheldPx": float(np.median(withheld)) if withheld else None,
        }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps({"direction": "source pixels to segment anchor pixels", "scale": "unscaled",
        "residualUnits": "working pixels", "edge": args.edge, "stride": args.stride, "top": args.top,
        "clip": args.clip.name, "gridSeed": {**seed, "focal": settings["focal"],
            "tileMetres": settings["tileMetres"], "scale": "estimated"} if args.grid else None,
        "polygon": args.polygon, "summary": summary, "frames": frames}, allow_nan=False))
    print(json.dumps(summary))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("clip", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--grid", type=Path, help="Optional square floor seed file")
    parser.add_argument("--stride", type=int, default=6)
    parser.add_argument("--edge", type=int, default=720)
    parser.add_argument("--top", type=float, default=0.25, help="Fraction to exclude at the top of each frame")
    parser.add_argument("--polygon", type=json.loads, help="Optional normalized ground polygon instead of --top")
    args = parser.parse_args()
    if args.stride < 1 or args.edge < 64 or not 0 <= args.top < 1:
        parser.error("Check stride, edge and top")
    cv2.setNumThreads(2)
    cv2.setRNGSeed(1)
    benchmark(args)
