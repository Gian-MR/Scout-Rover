import unittest

import cv2
import numpy as np

from benchmark_motion import Motion, fit_plane, ground_mask, warp


class MotionTests(unittest.TestCase):
    def test_ground_mask_excludes_every_car_and_manual_exclusions(self):
        mask = ground_mask((200, 300), [[60, 80, 90, 100], [200, 100, 230, 150]], 0.25)
        self.assertEqual(mask[40, 150], 0)
        self.assertEqual(mask[76, 60], 0)
        self.assertEqual(mask[120, 218], 0)
        self.assertEqual(mask[120, 125], 255)

    def test_polygon_is_normalized_and_must_enclose_visible_ground(self):
        for points in ([], [[0, 0], [1, 1]], [[0, 0], [1, 1], [1.1, 0]],
                       [[0, 0], [0.5, 0.5], [1, 1]], [[0, 0], [1, 0], [np.nan, 1]]):
            with self.subTest(points=points), self.assertRaises(ValueError):
                ground_mask((100, 100), [], 0.25, points)
        mask = ground_mask((100, 100), [], 0.25, [[0, 0.7], [1, 0.7], [0.5, 1]])
        self.assertEqual(mask[50, 50], 0)
        self.assertEqual(mask[78, 50], 255)

    def test_nonfinite_and_singular_observations_break_the_segment(self):
        points = np.random.default_rng(20).uniform(10, 190, (40, 2)).astype(np.float32)
        points[0, 1] = np.nan
        candidate, reason = fit_plane(points, points, (200, 200))
        self.assertIsNone(candidate)
        self.assertIn("invalid", reason["reason"])
        tracker = Motion("flow")
        image = np.random.default_rng(3).integers(0, 255, (240, 320), dtype=np.uint8)
        mask = np.full_like(image, 255)
        tracker.update(image, mask, 1)
        tracker.transform = np.zeros((3, 3))
        self.assertEqual(tracker.update(image, mask, 2)["state"], "lost")
        self.assertEqual(tracker.update(image, mask, 3)["anchor"], 3)

    def test_planar_camera_motion_with_a_moving_foreground(self):
        rng = np.random.default_rng(3)
        anchor = cv2.GaussianBlur(rng.integers(0, 256, (360, 480), np.uint8), (5, 5), 1)
        patch = rng.integers(0, 256, (80, 140), np.uint8)
        for method in ["flow", "orb"]:
            tracker = Motion(method)
            for i, shift in enumerate([0, 5, 10, 5, 0]):
                h = np.array([[1., 0.001*i, shift], [0, 1, shift], [0, 0, 1.]])
                frame = cv2.warpPerspective(anchor, h, (480, 360))
                left = 70 + 35*i
                frame[120:200, left:left+140] = patch
                mask = ground_mask(frame.shape, [[left, 120, left+140, 200]], 0.1)
                row = tracker.update(frame, mask, i)
                self.assertIsNotNone(row["toAnchor"], row)
                landmarks = np.array([[50., 230], [305, 248], [400, 140]])
                corrected = warp(warp(landmarks, h), np.array(row["toAnchor"]))
                np.testing.assert_allclose(corrected, landmarks, atol=2.5)
                self.assertEqual(row["anchor"], 0)

    def test_low_contrast_floor_recovers_without_changing_quality_gates(self):
        rng = np.random.default_rng(25)
        image = cv2.GaussianBlur(rng.integers(220, 228, (360, 480), np.uint8), (3, 3), 1)
        # A few very bright corners would dominate global feature selection.
        cv2.rectangle(image, (20, 35), (100, 92), 10, -1)
        shifted = cv2.warpAffine(image, np.float32([[1, 0, 4], [0, 1, 3]]), (480, 360))
        mask = np.full_like(image, 255)
        tracker = Motion("adaptive")
        tracker.update(image, mask, 0)
        row = tracker.update(shifted, mask, 1)
        self.assertEqual(row["state"], "tracked", row)
        np.testing.assert_allclose(warp([[250., 200.]], np.array(row["toAnchor"])), [[246., 197.]], atol=1)

    def test_low_texture_or_degenerate_features_invalidate_the_segment(self):
        tracker = Motion("flow")
        frame = np.zeros((120, 180), np.uint8)
        mask = np.full_like(frame, 255)
        tracker.update(frame, mask, 0)
        lost = tracker.update(frame, mask, 1)
        self.assertIsNone(lost["toAnchor"])
        self.assertIn("reason", lost)
        self.assertEqual(tracker.update(frame, mask, 2)["anchor"], 2)
        pts = np.arange(80, dtype=np.float32).reshape(40, 2)
        self.assertIsNone(fit_plane(pts, pts, frame.shape)[0])

    def test_outliers_in_withheld_matches_block_a_confident_but_wrong_transform(self):
        pts = np.random.default_rng(4).uniform(10, 190, size=(100, 2)).astype(np.float32)
        target = pts.copy()
        target[::5] += 20
        matrix, report = fit_plane(pts, target, (200, 200))
        self.assertIsNone(matrix)
        self.assertIn("withheld", report["reason"])


if __name__ == "__main__":
    unittest.main()
