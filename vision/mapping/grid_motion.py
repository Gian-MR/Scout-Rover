"""Offline square-floor tracking from an initial tile and estimated focal length."""
from time import perf_counter

import cv2
import numpy as np


def plane(camera, pose):
    rotation = cv2.Rodrigues(pose[:3])[0]
    return camera @ np.column_stack((rotation[:, :2], pose[3:]))


def residuals(segments, camera, pose):
    # Assign each line to its nearest integer grid coordinate on the floor.
    inverse = np.linalg.inv(plane(camera, pose))
    floor = segments @ inverse[:, :2].T + inverse[:, 2]
    # Ignore nearly horizontal rays and points behind the camera.
    visible = np.all(floor[:, :, 2] > 0.25 / pose[5], axis=1)
    floor[~visible] = [0, 0, 1]
    floor = floor[:, :, :2] / floor[:, :, 2:]
    axes = np.argmin(np.abs(floor[:, 1] - floor[:, 0]), axis=1)
    normals = np.eye(3)[axes]
    normals[:, 2] = -np.sum(normals[:, :2] * floor.mean(axis=1), axis=1).round()
    lines = normals @ inverse
    lines /= np.linalg.norm(lines[:, :2], axis=1, keepdims=True)
    distances = (segments * lines[:, None, :2]).sum(axis=2) + lines[:, 2:]
    distances[~visible] = 1e4
    return distances, lines, axes, normals


# Search radii in working pixels. A short timed step leaves little room for
# motion, so a line beside the predicted seam is more likely a reflection.
WIDE = (18, 12, 7, 4, 3, 2)
NEAR = (8, 6, 4, 3, 2, 2)
NEAR_MS = 120


def refine(segments, camera, pose, radii=WIDE):
    lengths = np.linalg.norm(segments[:, 0] - segments[:, 1], axis=1)
    prior = pose.copy()
    for radius in radii:
        errors, lines, axes, normals = residuals(segments, camera, pose)
        weight = (np.minimum(lengths, 120)/80) / (1 + np.mean(errors**2, axis=1)/radius**2)**2
        # Differentiate only perpendicular to the line. Motion along it
        # carries no information about the position of a seam.
        feet = segments - errors[:, :, None]*lines[:, None, :2]
        feet[weight < 1e-10] = segments[weight < 1e-10]
        xy = cv2.perspectiveTransform(feet, np.linalg.inv(plane(camera, pose))).reshape(-1, 2)
        points = np.column_stack((xy, np.zeros(len(xy))))
        _, jac = cv2.projectPoints(points, pose[:3], pose[3:], camera, None)
        jac = (jac[:, :6].reshape(-1, 2, 2, 6)*lines[:, None, :2, None]).sum(axis=2).reshape(-1, 6)
        weighted = jac.T * weight.repeat(2)
        # Regularize against the predicted pose when the car hides most
        # of a line family. Relax the prior as the inlier radius narrows.
        penalty = np.diag([15000, 15000, 6000, 1200, 1200, 2500]) * radius/10
        delta = np.linalg.solve(weighted @ jac + penalty, weighted @ errors.ravel() + penalty @ (prior-pose))
        pose = pose + delta
    errors, _, axes, normals = residuals(segments, camera, pose)
    good = np.max(np.abs(errors), axis=1) < 3
    counts = [len(set(normals[good & (axes == i), 2])) for i in range(2)]
    return pose, dict(lines=counts, support=round(float(lengths[good].sum())), inliers=int(good.sum()))


def supported(pose, info):
    return (np.isfinite(pose).all() and pose[5] > 0 and min(info["lines"]) >= 1 and
            sum(info["lines"]) >= 3 and info["inliers"] >= 6 and info["support"] >= 500)


def innovation(camera, predicted, pose, shape):
    """Largest floor displacement in tiles from the predicted view, near the image center."""
    h, w = shape
    pixels = np.array([[w/2, h/2, 1.], [w/2, 0.75*h, 1.]])
    before, after = (pixels @ np.linalg.inv(plane(camera, p)).T for p in (predicted, pose))
    visible = (before[:, 2] > 0.25/predicted[5]) & (after[:, 2] > 0.25/pose[5])
    if predicted[5] <= 0 or not visible.any():
        return np.inf
    before, after = (p[visible, :2] / p[visible, 2:] for p in (before, after))
    return float(np.linalg.norm(after-before, axis=1).max())


# Aliasing folds a prediction error of e tiles to 1-e. Leave a wide margin
# below half a tile. An error close to a whole tile still looks like zero.
MAX_INNOVATION = 0.25


class GridMotion:
    def __init__(self, corners, focal):
        self.corners = np.float64(corners)
        if (self.corners.shape != (4, 2) or not np.isfinite(self.corners).all() or
                not cv2.isContourConvex(self.corners.astype(np.float32)) or
                cv2.contourArea(self.corners.astype(np.float32), oriented=True) < 100 or
                not np.isfinite(focal) or focal <= 0):
            raise ValueError("Expected one clockwise tile and positive focal length in working pixels")
        self.focal = focal
        self.lost = False
        self.anchor = None
        self.last = None
        self.stride = None
        self.time = None
        self.detector = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD)
        self.pose = None

    def update(self, gray, mask, index, *, time_ms=None):
        """Use time_ms (media time) on every frame of a segment or on none."""
        start = perf_counter()

        def fail(reason):
            # A repeated tile pattern cannot resolve which cell was lost.
            self.lost = True
            return dict(state="lost", reason=reason, anchor=self.anchor, toAnchor=None, toGrid=None,
                        ms=(perf_counter()-start)*1000)

        if self.lost or (self.pose is not None and gray.shape != self.shape):
            return fail("needs new grid seed")
        if self.last is not None:
            step = index - self.last
            if step <= 0 or (self.stride is not None and step != self.stride):
                return fail("discontinuous frame index")
            self.stride = step
        # Without timestamps, one sample is the unit of time.
        elapsed = 1.
        if time_ms is not None and not np.isfinite(time_ms):
            return fail("invalid media time")
        if self.last is not None:
            if (time_ms is None) != (self.time is None):
                return fail("invalid media time")
            if time_ms is not None:
                elapsed = time_ms - self.time
                if elapsed <= 0:
                    return fail("invalid media time")
        self.last = index
        self.time = time_ms
        h, w = gray.shape
        self.shape = gray.shape
        if self.pose is None:
            self.camera = np.array([[self.focal, 0., w/2], [0., self.focal, h/2], [0., 0., 1.]])
            tile = np.float64([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]])
            ok, r, t = cv2.solvePnP(tile, self.corners, self.camera, None)
            if not ok or not np.isfinite(r).all() or not np.isfinite(t).all() or t.ravel()[2] <= 0:
                return fail("invalid camera seed")
            self.pose = np.r_[r.ravel(), t.ravel()]
            self.velocity = np.zeros(6)
            self.anchor = index
        detail = cv2.addWeighted(gray, 4, cv2.GaussianBlur(gray, (11, 11), 2), -4, 175)
        lines = self.detector.detect(detail)[0]
        if lines is None:
            return fail("no lines")
        segments = lines.reshape(-1, 2, 2).astype(float)
        segments = segments[np.linalg.norm(segments[:, 0]-segments[:, 1], axis=1) > 28]
        x, y = segments.mean(axis=1).astype(int).T
        segments = segments[mask[y, x] != 0]
        if len(segments) < 6:
            return fail("too few lines")
        predicted = self.pose + self.velocity*elapsed
        try:
            near = time_ms is not None and index != self.anchor and elapsed <= NEAR_MS
            pose, info = refine(segments, self.camera, predicted, NEAR if near else WIDE)
            if near and not supported(pose, info):
                pose, info = refine(segments, self.camera, predicted)
        except np.linalg.LinAlgError:
            return fail("singular grid")
        if not supported(pose, info):
            return fail("weak grid support")
        # The anchor corrects an approximate seed, so there is no motion to check.
        if index != self.anchor:
            try:
                error = innovation(self.camera, predicted, pose, gray.shape)
            except np.linalg.LinAlgError:
                return fail("singular grid")
            if not error <= MAX_INNOVATION:
                return fail("ambiguous grid step")
        change = (pose - self.pose)*0.75
        # Wrap both endpoints of the angular step at a half turn.
        def canonical(r):
            return cv2.Rodrigues(cv2.Rodrigues(r)[0])[0].ravel()
        if np.linalg.norm(pose[:3]) > np.pi:
            change[:3] = canonical(pose[:3]+change[:3])-canonical(pose[:3])
            pose[:3] = canonical(pose[:3])
        # Correcting an approximate seed is not motion.
        self.velocity = np.zeros(6) if index == self.anchor else change/elapsed
        self.pose = pose
        grid = plane(self.camera, pose)
        if index == self.anchor:
            self.start = grid
        inverse = np.linalg.inv(grid)
        # The seed has clockwise image winding, so up is negative local Z.
        vertical = -self.camera @ cv2.Rodrigues(pose[:3])[0][:, 2]
        return dict(**info, state="anchor" if index == self.anchor else "tracked",
                    anchor=self.anchor, ms=(perf_counter()-start)*1000, vertical=vertical.tolist(),
                    toAnchor=(self.start @ inverse).tolist(), toGrid=inverse.tolist())
