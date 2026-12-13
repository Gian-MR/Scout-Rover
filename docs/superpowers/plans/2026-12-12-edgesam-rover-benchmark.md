# EdgeSAM-3x rover segmentation implementation plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan inline. Steps use checkbox syntax for tracking.

**Goal:** Evaluate pretrained and RC-car-tuned EdgeSAM-3x against the current MobileSAM implementation on 22 photos and both 0 ms camera replays.

**Architecture:** Keep the experiment isolated. Use the existing YOLO boxes, padded crops, wheel hints, and mask response contract. Swap only the model under test. Train an optional EdgeSAM decoder on separate reviewed masks, then export it to the same Core ML interface.

**Tech stack:** Swift, Core ML, Node, Playwright, PyTorch, Python and Pillow.

## 1. Freeze the baseline and verify the model interface

- [ ] Record checksums for the current Swift mask engine, both replay files, and the 22 benchmark inputs. Record the EdgeSAM encoder and decoder download URLs and SHA-256 hashes. Keep artifacts outside the application checkout.
- [ ] Download the official EdgeSAM-3x Core ML archives documented below. Run `xcrun coremlcompiler compile <archive's .mlpackage> <trial directory>` for both packages. Inspect the compiled model descriptions. Expect an encoder image tensor and a decoder with image features, coordinate and label tensors, and scores and masks.
- [ ] Implement the isolated Swift runner at `<trial directory>/EdgeTrial.swift`. Transform the two YOLO box corners into labels 2 and 3 and available wheel points into label 1. Send one combined prompt and also retain a box-only comparison. Verify coordinate order against the exporter and check a non-square box for axis swaps. Map the selected mask back to a 256 by 256 binary mask with float32 samples to match /api/vision/mask.
- [ ] Run at least one known-photo request before collecting results. Require three successful deterministic requests, an unchanged input crop, a nonempty mask, and a result smaller than a full crop.

## 2. Run the 22-photo comparison

- [ ] Use the existing 22 crops and prompt metadata at `/tmp/scout-wheel-v2.MC0G4N/crops`. Run current MobileSAM, EdgeSAM-3x with a box, and EdgeSAM-3x with a box and wheel points on exactly those crops. Exclude the warm-up request and record per-photo mask time and output.
- [ ] Save before-and-after overlays for the 22 photos. Use the same review rule as the prior report. Count a photo as covered when each visible tire is substantially represented. Flag missed tires, crop edges, and visible shadow and reflection spill. With reviewed masks available, add per-image IoU and visible wheel pixel recall. Keep any conclusions from unreviewed masks labeled as qualitative.

## 3. Run both live replays

- [ ] Start an isolated Vite process on an unused port. Keep the existing user's dev server intact. Run the standard feed at `/tmp/scout-22.nXZNbs/moving.y4m` and the difficult feed at `/tmp/scout-wheel-v2.MC0G4N/moving.y4m`. Route only /api/vision/mask to the experimental model for candidate runs. Keep the MobileSAM implementation as the test control on the same route and match response dimensions.
- [ ] For each model and scene, warm up, then measure two alternating eight-second runs with all five controls on and the mask interval at 0 ms. Record presented FPS, completed mask/YOLO/depth requests per second, and median and p95 mask request time. If both models run through a test bridge, use the same bridge for both. Keep visual output and mask refresh rate separate from camera FPS.

## 4. Check labels, fine-tune and export

- [ ] Audit `vision/datasets/` and any supplied annotation exports. Require actual pixel masks for the rover including visible tires. YOLO boxes and pose points can supply prompts. If no verified masks exist, prepare a separate correction batch from distinct recordings, using pretrained mask proposals as annotation drafts. Include thin suspension, dark tires, occlusion, and reflective floors. Exclude the 22 photos, both replay source images, and near-duplicates from training and checkpoint selection.
- [ ] In the isolated trial directory, create `training/manifest.jsonl` with per-row fields `image`, `mask`, `box_xyxy`, `group`, and `split`. Reject absent or empty masks, size mismatches, group overlap, and held-out images by content hash or recording identity. Review contact sheets for wheels and background bleed before training.
- [ ] Use the official EdgeSAM-3x PyTorch checkpoint. Freeze image and prompt encoders, cache image embeddings, and train the mask decoder first. Start with a seed of 42, AdamW at 1e-4, batch size 4 through gradient accumulation, and up to 15 epochs. Use binary cross-entropy plus Dice loss on ground-truth masks and a mask-quality regression loss against measured IoU. Train on box-only and box-plus-point prompts with mild prompt jitter. Record whether MPS runs the smoke batch successfully and fall back to CPU only if it is feasible.
- [ ] Run a one-batch overfit smoke test before committing compute to the full run. Expect finite losses and a lower training loss. Pick the best checkpoint on the separate grouped validation set by mask IoU and visible wheel recall. Keep the zero-shot checkpoint as the control.
- [ ] Re-export the tuned decoder with the upstream Core ML exporter. Use the same frozen encoder. Check output dimensions, prompt shapes, and parity with PyTorch on the validation crops before running the held-out comparisons.

## 5. Compare and choose

- [ ] Present three rows for current MobileSAM, zero-shot EdgeSAM-3x, and tuned EdgeSAM-3x. Include complete wheel-coverage count, reflection/spill examples, both live scenarios, and missing measurements. Prefer a candidate only if it improves the 20/22 wheel-coverage baseline without visible regressions elsewhere and keeps camera, YOLO, and depth responsive in both replays. Carry tuned and zero-shot findings separately. Include training split provenance and enough metadata to reproduce the runs.

[Official EdgeSAM Core ML packages](https://github.com/chongzhou96/EdgeSAM#checkpoints) · [Upstream training documentation](https://github.com/chongzhou96/EdgeSAM/blob/master/README_TRAIN.md)

## Pilot completed on Dec 12, 2026

- [x] Compiled the upstream EdgeSAM-3x Core ML encoder and decoder. Measured box-only and box-plus-wheel prompts on all 22 original crops.
- [x] Reran the current MobileSAM, pretrained EdgeSAM-3x, and tuned EdgeSAM-3x on both 30 fps replays with the interval at 0 ms. The local pilot used two 5.5-second warm windows per combination. The same Playwright bridge ran all three candidates with all five controls enabled.
- [x] Ran a separate exploratory decoder fine-tune on Apple MPS using 32 MAE148 training crops and eight validation crops with MobileSAM pseudo-labels. File hashes for the 40 inputs did not match any of the 22 evaluation photos. The best checkpoint was epoch one of three.
- [x] Exported the chosen decoder and reran the 22-photo comparison and both replays. The pilot improved excessive floor coverage in a few photos, with visible spill remaining. It also lost much of the official export's live speed advantage.
- [ ] For a supervised follow-up, use independently reviewed pixel masks. Compare that export against the official EdgeSAM-3x build on darker surfaces, reflective tile, and physical moving-rover footage before changing the application default.
