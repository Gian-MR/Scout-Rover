# Tracking reliability on IMG_1869.MOV

The 31.7-second portrait clip shows the yellow buggy in direct front, rear and low side views. The original tracker usually kept the selected car. Its most visible error came from pairing the wheels incorrectly. At 18 seconds the four wheel dots were on tires, but the rails ran across the car and the arrow missed the front by 83°. With the update, the error there was about 3°.

## Controlled replay

The test selected the car once and processed 1,903 successive media timestamps at nominal 60 Hz. I marked front and rear axle centers at 64 half-second intervals on the source images. The same marks score both versions. The midpoint supplies the initial click. The tracker receives no direction labels.

| Measure | Original | Updated |
|---|---:|---:|
| Samples with a confirmed lock | 1,900/1,903 | 1,903/1,903 |
| Samples with four wheel points | 1,772/1,903 | 1,861/1,903 |
| Samples with a front arrow | 1,705/1,903 | 1,840/1,903 |
| Marked body axes within 20° | 55/64 | 63/64 |
| Marked front arrows within 20° | 52/64 | 61/64 |
| Marked views without an arrow | 10/64 | 3/64 |

The first three rows measure availability. A confirmed lock can coexist with an incorrect or missing skeleton. The last three use the marked views to assess orientation. The body axis is evaluated modulo 180°. The front arrow is evaluated over a full 360°. Missing arrows count against the 20° result. The updated arrows had a median error of about 1.4° where shown. The wing alone gave 58 correct directions. The tracker waited for confirmation on the initial frame, then showed 57 arrows from direct evidence and four from memory. The marks are approximate and the changes were developed on this clip, so these figures describe this footage.

| View | Original arrows within 20° | Updated arrows within 20° |
|---|---:|---:|
| Rear, 8–11.5 s | 8/8 | 8/8 |
| Front, 16–19.25 s | 4/7 | 7/7 |
| Rear, 30.5–31.5 s | 1/3 | 3/3 |
| Low side, 28–30 s | 1/5 | 3/5 |

### How closely did the skeleton fit the car?

I checked the saved overlays separately for wheel placement. I located the four blue dots in each rendered image, paired them using the recorded body axis, and compared the two resulting midpoints with the marked axle centers. The reconstructed axes matched the logged axes to within 0.13°. This check ignores front versus rear. It measures the position of the axles, so individual wheel errors can still cancel out.

With a tolerance of 20% of the marked wheelbase in the image, **both axle centers passed on 60/64 views**, up from 54/64. Missing skeletons count as misses. The remaining misses were at 6, 28.5, 29.5 and 30 s. At 30 s a wheel point landed on the yellow hood. The arrow still pointed to the correct end, but the front axle center was off by roughly a third of the projected wheelbase.

## Normal-speed playback

I selected the car at about 0.5 s and played the original file at 1× with MobileSAM in Chrome. The comparison used the visible canvas overlays at video callbacks. The callback counts varied slightly between runs. The 62 marked timestamps from 1 through 31.5 seconds were each matched to the nearest callback, within 17 ms in both runs.

| Measure | Original | Updated |
|---|---:|---:|
| Confirmed lock | 1,752/1,759 (99.6%) | 1,799/1,799 (100%) |
| Visible wheel skeleton | 92.3% | 95.4% |
| Visible arrow | 84.7% | 93.6% |
| Visible mask outline | 96.8% | 95.8% |
| Front arrow within 20° at the marked times | 54/62 (87.1%) | 59/62 (95.2%) |

During the slow pass from 13 to 14 s, the original tracker lost the lock at 13.57–13.72 s and showed an arrow on 33 of 58 callbacks. The update kept the lock, four wheels and arrow on all 60 callbacks in that second. In the front view at 18.5 s the original arrow was about 92° off.

The updated run showed 59 arrows at the matched times and withheld three, at 6.5, 29 and 29.5 s. The outline still flickered and was visible slightly less often in this run. Normal-speed measurements depend on inference timing.

The separate playback regression test counted a visible locked skeleton on all 93 checks across the three front and rear passes. The mask center was within the position tolerance at 60 of the 62 reviewed positions. That check does not measure the outline's fit to individual tires.

## Why the overlay changed

- **Front and rear views.** Perspective can make the wheelbase look shorter than either axle. When at least three distinct dark tire regions strongly agree, the estimator uses their elongated shapes to identify the lengthwise axis. Otherwise it keeps the existing chassis and rim checks.
- **Slow movement.** If the full image has no matching car or only a weak match, Core ML can make a second detection on a closer crop. A single confident match of similar size can restore the box. Multiple candidates stay subject to the existing identity checks. A narrow fragment at a frame edge cannot replace the reference used when the car returns.
- **Brief wheel dropouts.** For up to 200 ms after a direct wheel fit, local motion must match at all four tires, agree with the car’s motion, and keep all four points inside a fresh detection. These tracked points cannot refresh the timer or count as new wing observations. A fresh fit supported by the wing takes priority.

## Remaining limitations

The controlled replay withheld the arrow at 0 s while waiting for confirmation, then at 29 and 29.5 s. The car stayed selected. Near 29 s, the low side view hides the far wheels and the wing is difficult to distinguish. At 29 s the tracker still had the correct body axis but could not confirm the front. At 29.5 s it lost the four-wheel fit. Between labels, a brief unstable wheel fit around 28.8–28.9 s still shifted the arrow. Clipping at the right edge near 6.5 s affected normal playback even though the controlled replay recovered the arrow there.

## Regression checks

The [original benchmark](rover-heading-results.md) and the rerun gave the same number of arrows within 20° on each older video and across the photos.

| Source | Updated lock samples | Front arrows within 20° | No arrow on scorable views |
|---|---:|---:|---:|
| IMG_1862 | 621/621 | 53/56 | 2 |
| IMG_1863 | 1,233/1,234 | 50/54 | 4 |
| IMG_1866 | 534/633 | 28/33 | 4 |
| IMG_1869 | 1,903/1,903 | 61/64 | 3 |
| All four videos | 4,291/4,391 | 192/207 | 13 |
| 22 photos | — | 17/24 cars | 7 |

The two other scorable video views missed by less than 1° beyond the tolerance. No marked arrow pointed to the wrong end. IMG_1866 starts with the car partly offscreen and includes two exits. The tracker recovered at 1.483 and 7.017 s. The separate normal-speed test also passed both exit and return checks.

All four videos show the yellow buggy. The photo results were 13/13 for the yellow buggy, 3/5 for the orange buggy and 1/6 for the truck. Two photos each contained two cars. The low truck result is the biggest reason to avoid assuming the same video performance on a different body or wing.

## Reproduce

Start the station on Apple Silicon with Chrome and run the following from the repository root.

```sh
node 01_frontend/tests/rover-heading.mjs "$HOME/Downloads" 1869
node 01_frontend/tests/rover-video.mjs "$HOME/Downloads" 1869
```

The first command writes the chronological measurements and a frame gallery in `test-results/rover-heading/`. The second plays the clip at normal speed with MobileSAM and checks the visible outline, lock continuity and skeleton in the three end views. See the [README](../README.md#check-rover-video-tracking) for the complete suite.
