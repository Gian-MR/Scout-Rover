import unittest

import cv2
import numpy as np

from grid_motion import GridMotion
from benchmark_motion import warp


CORNERS = [[102, 260], [202, 260], [202, 360], [102, 360]]


def tiles(shift):
    image = np.full((720, 405), 235, np.uint8)
    for x in range(2 + shift % 100, 405, 100):
        cv2.line(image, (x, 0), (x, 719), 90, 2)
    for y in range(60, 720, 100):
        cv2.line(image, (0, y), (404, y), 90, 2)
    return image


def run(shifts, times=None, corners=CORNERS):
    tracker = GridMotion(corners, 570)
    return [tracker.update(tiles(shift), np.full((720, 405), 255, np.uint8), i,
                           **({} if times is None else {"time_ms": times[i]}))
            for i, shift in enumerate(shifts)]


class GridTests(unittest.TestCase):
    def assert_shift(self, result, shift):
        self.assertEqual(result["state"], "tracked", result)
        np.testing.assert_allclose(warp([[200 + shift, 300]], np.array(result["toAnchor"])), [[200, 300]], atol=3)

    def test_a_jump_past_half_a_tile_is_lost_instead_of_snapping_to_the_wrong_seam(self):
        for jump in (45, 55, 70, -55):
            with self.subTest(jump=jump):
                results = run([0, 0, 0, jump, jump])
                self.assertEqual(results[2]["state"], "tracked")
                self.assertEqual(results[3]["reason"], "ambiguous grid step")
                self.assertIsNone(results[3]["toGrid"])
                self.assertEqual(results[4]["state"], "lost")

    def test_prediction_allows_fast_motion_after_a_gradual_start(self):
        shifts = [0, 15, 35, 60, 90, 125, 165, 210, 260, 315, 370]
        for shift, result in zip(shifts[1:], run(shifts)[1:]):
            self.assert_shift(result, shift)

    def test_correcting_a_rough_seed_does_not_count_as_motion(self):
        seed = [[x + 38, y] for x, y in CORNERS]
        self.assertEqual([r["state"] for r in run([0, 0, 0], corners=seed)], ["anchor", "tracked", "tracked"])

    def test_media_time_scales_the_prediction_across_uneven_intervals(self):
        shifts = [0, 16, 32, 80]
        times = [1000, 1040, 1080, 1200]
        self.assertEqual(run(shifts)[3]["reason"], "ambiguous grid step")
        for shift, result in zip(shifts[1:], run(shifts, times)[1:]):
            self.assert_shift(result, shift)

    def test_a_fading_seam_does_not_hand_over_to_a_reflection_beside_it(self):
        # One seam each way through the marked corner, a short far seam, then
        # glare stripes 12 px away that outlast it. Only the far seam sets the tilt.
        def scene(seam, stripe):
            image = np.full((720, 405), 235, np.uint8)
            cv2.line(image, (202, 0), (202, 719), 90, 2)
            cv2.line(image, (0, 360), (404, 360), 90, 2)
            if seam:
                cv2.line(image, (0, 260), (70, 260), 90, 2)
            if stripe:
                for y in (248, 242, 236):
                    cv2.line(image, (0, y), (70, y), 90, 2)
            return image
        tracker = GridMotion(CORNERS, 570)
        mask = np.full((720, 405), 255, np.uint8)
        shots = [(True, False)]*3 + [(True, True)]*3 + [(False, True)]*20
        for i, shot in enumerate(shots):
            result = tracker.update(scene(*shot), mask, i, time_ms=1000 + 50*i)
            if result["state"] == "lost":
                return
            np.testing.assert_allclose(warp([[202, 260]], np.array(result["toGrid"])), [[1, 0]], atol=0.05)

    def test_media_time_must_increase_and_be_present_throughout(self):
        for times in ([0, 100, 100], [0, 100, 50], [0, 100, float("nan")], [0, 100, None], [None, None, 100]):
            with self.subTest(times=times):
                results = run([0, 0, 0], times)
                self.assertEqual(results[1]["state"], "tracked")
                self.assertEqual(results[2]["reason"], "invalid media time")

    def test_missing_grid_cannot_reuse_the_original_seed(self):
        tracker = GridMotion([[102, 260], [202, 260], [202, 360], [102, 360]], 570)
        image = np.full((720, 405), 235, np.uint8)
        mask = np.full_like(image, 255)
        self.assertIsNone(tracker.update(image, mask, 0)['toAnchor'])
        self.assertIsNone(tracker.update(image, mask, 1)['toGrid'])

    def test_a_seek_requires_a_new_seed_even_if_the_same_pattern_is_visible(self):
        tracker = GridMotion([[102, 260], [202, 260], [202, 360], [102, 360]], 570)
        image = np.full((720, 405), 235, np.uint8)
        image[:, 2::100] = 0
        image[60::100, :] = 0
        mask = np.full_like(image, 255)
        self.assertEqual(tracker.update(image, mask, 0)["state"], "anchor")
        self.assertEqual(tracker.update(image, mask, 6)["state"], "tracked")
        self.assertEqual(tracker.update(image, mask, 0)["state"], "lost")

    def test_rotating_grid_compensates_the_camera_even_with_foreground_motion(self):
        image = np.full((720, 405), 235, np.uint8)
        for x in range(2, 405, 100):
            cv2.line(image, (x, 0), (x, 719), 90, 2)
        for y in range(60, 720, 100):
            cv2.line(image, (0, y), (404, y), 90, 2)
        tracker = GridMotion([[102, 260], [202, 260], [202, 360], [102, 360]], 570)
        for i in range(41):
            rotation = cv2.getRotationMatrix2D((202, 360), 5*i, 1)
            frame = cv2.warpAffine(image, rotation, (405, 720), borderValue=235)
            mask = np.full_like(frame, 255)
            x = 3*i
            frame[200:450, x:x+160] = 0
            mask[190:460, :x+170] = 0
            result = tracker.update(frame, mask, i)
            self.assertIsNotNone(result['toAnchor'], (i, result))
            points = [[130, 260], [250, 540]]
            moved = warp(points, np.vstack([rotation, [0, 0, 1]]))
            np.testing.assert_allclose(warp(moved, np.array(result['toAnchor'])), points, atol=3)


if __name__ == '__main__':
    unittest.main()
