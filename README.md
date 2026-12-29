# Scout-Rover

[Local benchmark results and remaining field tests](docs/local-vision-results.md) · [2D waypoint simulation](simulation/README.md) · [Engineering roadmap](docs/roadmap/00-master-plan.md)

Start the web app with `npm run dev`. Choose **Device camera**, open a video file, or select **Images**, then open the **Vision** panel in **Mission controls**.

**YOLO MAE** uses Core ML for inference on Apple Silicon through the local Vite server. The camera status shows the active backend. Browser CPU inference is used if the native service is unavailable.

**Rover skeleton** marks the wheels and connects the axles. The arrow points toward the estimated front of the car in the camera image, even when the car backs up. A green arrow means the camera sees evidence of a rear wing. Photos and unlocked previews use one frame. Click the car in a video to lock it and require two agreeing observations. An amber arrow follows the skeleton for up to half a second after the wing becomes unclear. Conflicting evidence hides the arrow. A hidden wheel can also make the skeleton disappear. If an AprilTag supplies the locked car's heading, its arrow takes priority.

Turn on **Rover mask**, then click a detected RC car to see its silhouette. When Live depth is on, click the car in the original image on the left. Either the skeleton or mask toggle enables YOLO MAE automatically. Turning YOLO MAE off releases the lock and turns off both dependent features.

During video playback the overlay follows measured movement between detections. If a car detection is weak or missing, Core ML can retry on a closer crop. In front and rear views the skeleton uses tire shapes to help distinguish axles from the sides of the car. A locked skeleton can bridge a poor wheel fit for up to 0.2 seconds when the camera can still follow all four tire patches.

When the rover leaves the frame, the outline disappears. The station keeps looking for the car you selected and locks onto it again when it returns, using its colors and the cars it has seen beside it. If two cars look too alike to tell apart, or the station picks the wrong one, click your rover. Clicking the locked car releases it. On smooth, light floors, video mask cleanup helps separate the tires and chassis from shadows.

Use **Mask model** under **Vision** to switch between MobileSAM (the default) and EdgeSAM-3x while the rover is locked. EdgeSAM-3x uses the pretrained weights with extra cleanup for smooth, reflective backgrounds. Both run on Core ML alongside the other enabled features with a 0 ms sampling interval and one mask request at a time. Run the station locally on Apple Silicon with Xcode selected. Provision the weights before going offline with `npm run vision:prepare`. [MobileSAM Core ML packages](https://huggingface.co/mlboydaisuke/MobileSAM-CoreML) · [EdgeSAM-3x Core ML packages](https://github.com/chongzhou96/EdgeSAM#checkpoints)

**AprilTag** enables tag detection and telemetry.

Select **Live depth** in **Mission controls** to see relative depth for the current camera feed, video, or image. On Apple Silicon, the local Vite server builds the runner with the Xcode toolchain and runs Apple’s cached Depth Anything V2 Small FP16 model with Core ML. Core ML chooses among the Neural Engine, GPU, and CPU. If the native runner is unavailable, a browser worker can use the provisioned ONNX model from the same local server. The left pane shows the exact frame used for the depth map on the right. Yellow indicates nearer surfaces and purple indicates farther surfaces within the same frame. The estimates are relative. Depth updates at the model's inference rate while the camera keeps streaming.

## Prepare for offline operation

Run `npm ci` and `npm run vision:prepare` once while online. Use Node 24 and, on Apple Silicon, Xcode with the command line tools selected. The setup command fetches missing pinned assets, verifies SHA-256 checksums and leaves existing files intact on verification errors. Run `npm run vision:check` with networking disabled to verify local models without downloads. A damaged package must be moved aside before setup can replace it.

Start `npm run dev` on loopback. For a built copy, run `npm run build`, then `npm run vision:inventory` and `node_modules/.bin/vite preview 01_frontend --host 127.0.0.1`. Rebuild after provisioning. The inventory in `test-results/asset-inventory.json` includes all browser code, workers, runtime binaries, icons, fonts and weights, plus native model checksums. Keep the server local. No inference endpoint needs a public URL.

| Resource | Location and provenance |
| --- | --- |
| YOLO MAE | Repository ONNX and Core ML packages under `vision/`. See [Ultralytics terms](vision/yolo/models/ULTRALYTICS-LICENSE.txt) and [dataset notes](vision/yolo/docs/mae148-experiments.md). |
| Browser depth | [Quantized Depth Anything V2 Small](https://huggingface.co/onnx-community/depth-anything-v2-small) under ignored `01_frontend/public/models/`. Vite copies this into the local build. |
| Apple depth and masks | `~/Library/Caches/Scout-Rover`. See [Apple depth](https://huggingface.co/apple/coreml-depth-anything-v2-small), [MobileSAM](https://huggingface.co/mlboydaisuke/MobileSAM-CoreML) and [EdgeSAM](https://github.com/chongzhou96/EdgeSAM) for checkpoint terms. Model revisions are pinned in the setup script. |
| Browser runtime | npm lockfile pins ONNX Runtime Web, Geist, IBM Plex Mono and other dependencies. Fonts and WebAssembly ship locally. The [ArUco license](01_frontend/public/vendor/aruco/LICENSE.txt) accompanies its scripts. |

Use these downloads locally. Review original model and dependency terms before redistribution. Missing native depth or detection can use verified local browser weights. Missing mask packages disable that mask. No server or worker downloads replacements during operation. With the server running, set `STATION_URL` to its local URL and run `npm run test:offline` in Chrome to exercise cold browser contexts with external requests blocked, including a missing depth model. Run `npm run test:unit` for the no-camera suite.

For a repeatable load test, run `node 01_frontend/tests/vision-soak.mjs centered-rover.jpg 900 mobilesam` against the local preview. Use a JPEG with one centered, detectable rover. The test streams a slightly shifting still through the real detector, skeleton, mask and depth pipelines. It writes aggregate timings and sampled browser heap under `test-results/`. This is a synthetic camera load test. Phone capture and vehicle motion need separate trials.

## Inspect photos

Choose **Images** in the camera source dropdown. Use **Open images…** for one or more photos or **Open folder…** to include images in its subfolders. Use **Previous** and **Next** to move through the set. JPEG, PNG, and WebP are examples of formats the browser can open.

Enabled vision features analyze each photo when it opens. The rover mask starts when you lock onto a detected car in the photo. With **Live depth** on, each photo gets its own relative-depth map. Rover detections, goal markers, and obstacles stay associated with the photo while the set is open.

## Check rover video tracking

Run `npm run test:unit` for the automated checks that need no recordings.

For the Playwright checks, start `npm run dev` locally on Apple Silicon with Chrome and Xcode installed. Set `STATION_URL` if the station is running somewhere other than `http://127.0.0.1:5173`. Pass the folder containing the original `IMG_1862.MOV`, `IMG_1863.MOV`, `IMG_1866.MOV` and `IMG_1869.MOV` files. Only the annotations are included in the repository.

```sh
assets="$HOME/Downloads/Scout Assets"
node 01_frontend/tests/rover-video.mjs "$assets"
MASK_MODEL=edgesam node 01_frontend/tests/rover-video.mjs "$assets"
node 01_frontend/tests/rover-segmentation.mjs "$assets"
node 01_frontend/tests/rover-skeleton.mjs "$assets"
node 01_frontend/tests/rover-heading.mjs "$assets"
```

Two more checks use `IMG_2043.MOV`, which shows three cars. Each car is selected in turn. The first check replays the video in 69 runs, including runs where the car is covered, the picture goes black, the camera pans away or the car never comes back. Two of them, `gone-3` and `twin-pan`, still end with the Vorza lock on the Firestorm for a while, so the full check reports a failure. The second clicks each car in the running station and plays the video with one loop and four seeks. Set `MASK=1` on the second to include the rover mask.

```sh
node 01_frontend/tests/multi-rover.mjs "$assets"
node 01_frontend/tests/multi-rover-playback.mjs "$assets"
```

The playback test selects the rover once per clip and checks the visible overlay through exits and returns. On IMG_1869 it also checks the lock and the visible skeleton in front and rear views. The segmentation test compares both models against the same hand-marked frames using fixed detector boxes and wheel prompts. The skeleton test estimates the wheels again on 30 selected crops. It counts missing skeletons and body lines more than 20° from the manually reviewed axis as misses.

The heading test also expects the 22 original photos in `$assets/RC cars/`. It runs the tracker at successive media timestamps with Core ML, measures 360° heading against marked axle centers, and selects each car in a photo independently. It writes a local gallery and JSON diagnostics under `test-results/rover-heading/`. Open `index.html` to inspect the overlays.

To replay just the new video, append `1869` to either the playback or heading command. Both accept a list of clip numbers. The heading test also accepts `photos`. See the [continuous tracking comparison](docs/rover-tracking-1869.md) and the [original heading benchmark](docs/rover-heading-results.md).

## Record and inspect a session

Choose a camera, clip, or Images. Open **Local session** in Mission controls and select **Record** before playing the test or opening the photos. The default records new frame metadata and vision results in this tab, without filenames, pixels or audio. **Include overlay coordinates** adds normalized boxes, landmarks and crop geometry. With a device camera, **Include silent camera video** enables a separate MediaRecorder file. Keep the original for file replay. Recording video ends on a source change. Camera video is an approximate timing reference.

**Stop recording** shows fresh tracking results per second (age ≤200 ms), 95th-percentile age, frames without a completed tracking sample and gaps in the browser's presented-frame counter. Ages measure arrival in the browser to result completion. A result can report no detection. Slow or disabled inference and decoder drops are different conditions. Repeated analysis of one frame counts once, using the earliest completion per model type. **Save JSON** and **Save video** write separate local files. **Open JSON** reviews saved observations without running inference. **Clear session** releases the tab's copy and leaves downloaded files alone. Reloading discards unsaved data. Metadata stops at 60,000 frames or 64 MiB. Video has a separate 64 MiB limit and is discarded on overflow.

Use the review slider to inspect each frame. **Attach video** pairs a local original with the current pass and shows recorded detections and wheels over it. Matching dimensions and duration are checked. Pick the correct original because names and hashes of your recordings are not stored. Changing pass detaches the file. Camera footage uses approximate elapsed arrival time, while clips use recorded media time. Review never runs a detector or changes the current camera source.

Enable **Live depth** and opt into **Save raw depth once per second** to keep a full relative-depth result per second of video or per photo. This can fill the recording limit quickly. **Depth samples** restricts the slider to saved maps and **All frames** returns to the same frame. Float values use base64-encoded little-endian 32-bit samples in row-major order under `depthF32LE`. The exported `decodeDepth(observation)` helper reads them.

The JSON uses `scout-session/1`. Each original frame has a session, source, epoch, sequence, oriented dimensions and two clocks. An epoch changes on discontinuities such as seeking. Media time is in milliseconds or null for photos. Arrival and completion use the same monotonic page clock. Coordinates are fractions of original width and height, with origin at top left. A mask crop is in this same space. Depth dimensions span the whole original and depth values are relative. Use `replayFrames(data, { epoch, asOfMs })` in `01_frontend/src/features/session/recorder.js` to limit playback to results already available by a given time.

## Match a selected rover

Open **Rover profile** under Mission controls. Save a name in one of three local slots. Dimensions and limits are optional measurements, separate from simulator defaults. Lock the car, enable **Rover mask**, and use **Save masked view** from different angles. Each slot stores up to eight compact color and silhouette descriptors in this browser, without photos. Delete a slot with **Delete profile**.

Click a detected car to match its dominant paint against the yellow Losi, orange-panel Vorza, black HPI Firestorm with orange accents, and saved masked views. The green box shows the profile name alongside the car detection confidence. Paint matching is approximate and can confuse similar cars. Ambiguous paint stays generic. With Rover mask enabled, two distinct matching views can supersede the initial color match. Use **Current lock** to override. Losing, changing or releasing the lock clears the choice. A profile is identification evidence only. It does not establish map scale, clearance or steering safety. See [local profile evaluation](docs/profile-evaluation.md).
