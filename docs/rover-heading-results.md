# Camera-only rover heading results

This report records the original three-clip benchmark. See the [fourth clip comparison](rover-tracking-1869.md) for the subsequent tracking changes and regression results.

The final tracker pointed to the correct end at **133 of 143 scorable video timestamps** and **17 of 24 car appearances in 22 photos**. It withheld the other arrows. The three videos show the same yellow buggy. The photos reveal the largest limitation for other cars. The black truck got an arrow in only one of six views.

## Final replay

| Source | Scorable | Correct end | Reversed | Unknown | Coverage | Within 20° | Median error when shown |
|---|---:|---:|---:|---:|---:|---:|---:|
| IMG_1862 | 56 | 54 | 0 | 2 | 96.4% | 53 | 2.4° |
| IMG_1863 | 54 | 50 | 0 | 4 | 92.6% | 50 | 1.9° |
| IMG_1866 | 33 | 29 | 0 | 4 | 87.9% | 28 | 1.7° |
| All video | 143 | 133 | 0 | 10 | 93.0% | 131 | 2.0° |
| Yellow buggy photos | 13 | 13 | 0 | 0 | 100.0% | 13 | 1.3° |
| Orange buggy photos | 5 | 3 | 0 | 2 | 60.0% | 3 | 6.3° |
| Truck photos | 6 | 1 | 0 | 5 | 16.7% | 1 | 0.6° |
| All photo cars | 24 | 17 | 0 | 7 | 70.8% | 17 | 1.4° |

An arrow is on the correct end when the absolute wrapped error is below 90°. Coverage is the fraction of scorable views that received an arrow, including detection and lock failures in the denominator. All arrows at the final scored timestamps were on the correct end, so coverage also equals the fraction of all scorable views answered correctly in this run. Two video arrows missed the stricter 20° target. The axle labels are approximate, particularly near the frame boundary.

**First test and revision.** I developed on IMG_1862 and checked IMG_1863 before first scoring IMG_1866. That initial run on IMG_1866 produced 25 correct, 2 reversed and 6 unknown. During a fast pan, the detector mistook a broad hood and suspension pattern for a wing. The arrow pointed backward for 10 consecutive samples from 0.467 through 0.617 s, including the labels at 0.5 and 0.6 s. The first photo run produced 14 correct, 0 reversed and 10 unknown. I tightened the checks for panel thickness, edges and tips, added low-contrast support beyond the axle, and retried weak wheel geometry at a second scale. The table shows the rerun on those same files. It measures these examples after refinement and cannot establish accuracy on unseen cars.

## Where it failed

- **IMG_1862** needed a second observation at 0 s and lost a wheel fit at 11.5 s. The error at 14 s was 20.8°.
- **IMG_1863** needed a second observation at 0 s and lost wheel geometry on partial views at 15, 15.25 and 18 s.
- **IMG_1866** started too far offscreen for a matching selection. Wing evidence was unclear at 0.4 s and the skeleton was missing at 1.5 and 4.6 s. The error at 3.5 s was 20.7°.
- Across the clips, **11/18 partial views** and **122/125 other scorable views** had correct arrows. The ten unscorable timestamps all had no arrow. They were IMG_1863 at 17.5 and 17.917 s and IMG_1866 at 0.2, 1, 4.4, 4.433, 4.5, 6.5, 7 and 7.033 s. At 6.5 s the car was absent. The other nine showed only a fragment.

All 24 photo cars were detected and selectable. Two images contained two cars, each selected independently. Seventeen images contained at least one correct arrow. These are repeat views of three vehicles.

| Photo | Selected car | Observation when the arrow was withheld |
|---|---|---|
| IMG_1795 | Orange buggy | A wheel landmark landed on the wing. |
| IMG_1795 | Truck | The smaller distant car had no usable four-wheel fit. |
| IMG_1796 | Truck | One wheel point landed on the background. The body axis was about 34° off. |
| IMG_1797 | Truck | One rear landmark landed on the body and narrowed the inferred axle. |
| IMG_1798 | Truck | The low head-on view gave a nearly sideways skeleton, about 84° off. |
| IMG_1799 | Orange buggy | The wheels lined up but the distant wing was nearly edge-on. |
| IMG_1800 | Truck | The wheels lined up but the narrow rear panel gave weak evidence. |

The wing scorer uses brightness edges and panel geometry. The existing wheel finder still uses a yellow-rim cue alongside dark tires. Even a correctly aligned body axis cannot guarantee that all four wheel landmarks are on tires. More video of the orange buggy and truck would be needed to test memory on them.

## What memory changed

| Clip | Wing alone, correct / scorable | With memory, correct / scorable | First arrow after selection | Arrow after a recovered lock, media times |
|---|---:|---:|---:|---|
| IMG_1862 | 53/56 | 54/56 | 33 ms | 10.300 → 10.333 s |
| IMG_1863 | 51/54 | 50/54 | 17 ms | 17.550 → 18.083 s |
| IMG_1866 | 28/33 | 29/33 | 50 ms | 1.483 → 1.550, 6.100 → 6.117, 7.017 → 7.133 s |

Wing alone used the same detections and displayed axes. Memory recovered three labeled views and withheld two initial arrows while waiting for confirmation, for a net gain of one. Its larger benefit was stability. A single-frame measurement reversed at 14.600 s on IMG_1863. The locked tracker suppressed it. Among 2,488 scheduled samples, 73 locked arrows used memory. No locked arrows jumped more than 120° within 0.5 s, and a check against the nearest available labels found no sustained wrong-way episode. Only the marked timestamps are individually scored.

On 53 scorable frames with existing reference boxes, the wing alone got 45 correct using fixed crops and 46 using live detector boxes. Memory brought that to 48 on the same subset. Across the fixed crops, wheel fitting averaged 3.7 ms. The wing check added about 1.6 ms per available skeleton, or 1.4 ms averaged over all crops. These timings exclude decoding, YOLO and rendering.

## Normal-speed playback

A separate Chrome run selected the car at about 0.5 s, enabled MobileSAM and played each clip at 1×. I sampled the actual canvas arrow at the nearest video callback within 50 ms of each available label after playback resumed. Results vary with inference speed. The tracker got **125/135 correct** with ten unknowns and zero reversed arrows. Of the 125 answers, 124 were within 20°. The earlier start of the controlled replay accounts for the different denominators.

| Clip | Correct / scorable | Coverage | Missing arrows at labeled times |
|---|---:|---:|---|
| IMG_1862 | 52/53 | 98.1% | 11.5 s |
| IMG_1863 | 48/52 | 92.3% | 15.25, 15.417, 15.5, 18 s |
| IMG_1866 | 25/30 | 83.3% | 0.6, 1.5, 1.6, 4.6, 7.167 s |

IMG_1866 fell below the proposed 85% coverage target at normal speed. After the two long exits, the arrow reappeared at 1.65 and 7.27 s, about 0.10 and 0.14 s later than in controlled replay. All clips finished locked. No 180° jumps were observed during this playback.

## Reproduce the controlled replay

With the local station running, follow the [README](../README.md#check-rover-video-tracking) and run `node 01_frontend/tests/rover-heading.mjs "$HOME/Downloads"`. Open `test-results/rover-heading/index.html` to compare the arrow against the marked axle centers. The JSON files contain the scored rows and chronological samples. Original photos and videos stay local.

The [fixture](../01_frontend/tests/fixtures/rover-heading.json) was marked from the source images before scoring. It includes all 30 existing skeleton timestamps, extra reference crops and half-second samples. The test drives the production tracker at nominal 30 Hz for IMG_1862 and 60 Hz for the other two, keeping the intervening observations. A simulated click uses the midpoint of the two marked axles to select a car. The algorithm receives no front label. The benchmark checks at least 95% correct ends among answers and 85% coverage per video, a 60% aggregate coverage floor for photos, and no arrows at unscorable labels.
