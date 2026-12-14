# Scout-Rover

Start the web app with `npm run dev`. Choose **Device camera**, open a video file, or select **Images**, then open the **Vision** panel in **Mission controls**.

**YOLO MAE** uses Core ML for inference on Apple Silicon through the local Vite server. The camera status shows the active backend. Browser CPU inference is used if the native service is unavailable.

**Rover skeleton** marks the wheels and connects the axles. The arrow points toward the estimated front of the car in the camera image, even when the car backs up. A green arrow means the camera sees evidence of a rear wing. Photos and unlocked previews use one frame. Click the car in a video to lock it and require two agreeing observations. An amber arrow follows the skeleton for up to half a second after the wing becomes unclear. Conflicting evidence hides the arrow. A hidden wheel can also make the skeleton disappear. If an AprilTag supplies the locked car's heading, its arrow takes priority.

Turn on **Rover mask**, then click a detected RC car to see its silhouette. When Live depth is on, click the car in the original image on the left. Either the skeleton or mask toggle enables YOLO MAE automatically. Turning YOLO MAE off releases the lock and turns off both dependent features.

During video playback the overlay follows measured movement between detections. If a car detection is weak or missing, Core ML can retry on a closer crop. In front and rear views the skeleton uses tire shapes to help distinguish axles from the sides of the car. A locked skeleton can bridge a poor wheel fit for up to 0.2 seconds when the camera can still follow all four tire patches.

When the rover leaves the frame, the outline disappears. The station looks for a matching return for up to 1.2 seconds. If the lock is lost or several cars could match, click the rover again. On smooth, light floors, video mask cleanup helps separate the tires and chassis from shadows.

Use **Mask model** under **Vision** to switch between MobileSAM (the default) and EdgeSAM-3x while the rover is locked. EdgeSAM-3x uses the pretrained weights with extra cleanup for smooth, reflective backgrounds. Both run on Core ML alongside the other enabled features with a 0 ms sampling interval and one mask request at a time. Run the station locally on Apple Silicon with Xcode selected. Vite downloads and caches each model on first use. [MobileSAM Core ML packages](https://huggingface.co/mlboydaisuke/MobileSAM-CoreML) · [EdgeSAM-3x Core ML packages](https://github.com/chongzhou96/EdgeSAM#checkpoints)

**AprilTag** enables tag detection and telemetry.

Select **Live depth** in **Mission controls** to see relative depth for the current camera feed, video, or image. On Apple Silicon, the local Vite server downloads and caches Apple’s Depth Anything V2 Small FP16 model on first use, builds the runner with the Xcode toolchain, and runs inference with Core ML. Core ML chooses among the Neural Engine, GPU, and CPU. If the native runner is unavailable, the browser downloads its ONNX weights and runs inference locally in a worker. The left pane shows the exact frame used for the depth map on the right. Yellow indicates nearer surfaces and purple indicates farther surfaces within the same frame. The estimates are relative. Depth updates at the model's inference rate while the camera keeps streaming.

## Inspect photos

Choose **Images** in the camera source dropdown. Use **Open images…** for one or more photos or **Open folder…** to include images in its subfolders. Use **Previous** and **Next** to move through the set. JPEG, PNG, and WebP are examples of formats the browser can open.

Enabled vision features analyze each photo when it opens. The rover mask starts when you lock onto a detected car in the photo. With **Live depth** on, each photo gets its own relative-depth map. Rover detections, goal markers, and obstacles stay associated with the photo while the set is open.

## Check rover video tracking

Run `node --test 01_frontend/tests/*.test.mjs 01_frontend/tests/tag-geometry.mjs` for the automated checks that need no recordings.

For the Playwright checks, start `npm run dev` locally on Apple Silicon with Chrome and Xcode installed. Set `STATION_URL` if the station is running somewhere other than `http://127.0.0.1:5173`. Pass the folder containing the original `IMG_1862.MOV`, `IMG_1863.MOV`, `IMG_1866.MOV` and `IMG_1869.MOV` files. Only the annotations are included in the repository.

```sh
node 01_frontend/tests/rover-video.mjs "$HOME/Downloads"
MASK_MODEL=edgesam node 01_frontend/tests/rover-video.mjs "$HOME/Downloads"
node 01_frontend/tests/rover-segmentation.mjs "$HOME/Downloads"
node 01_frontend/tests/rover-skeleton.mjs "$HOME/Downloads"
node 01_frontend/tests/rover-heading.mjs "$HOME/Downloads"
```

The playback test selects the rover once per clip and checks the visible overlay through exits and returns. On IMG_1869 it also checks the lock and the visible skeleton in front and rear views. The segmentation test compares both models against the same hand-marked frames using fixed detector boxes and wheel prompts. The skeleton test estimates the wheels again on 30 selected crops. It counts missing skeletons and body lines more than 20° from the manually reviewed axis as misses.

The heading test also expects the 22 original photos in `$HOME/Downloads/RC cars/`. It runs the tracker at successive media timestamps with Core ML, measures 360° heading against marked axle centers, and selects each car in a photo independently. It writes a local gallery and JSON diagnostics under `test-results/rover-heading/`. Open `index.html` to inspect the overlays.

To replay just the new video, append `1869` to either the playback or heading command. Both accept a list of clip numbers. The heading test also accepts `photos`. See the [continuous tracking comparison](docs/rover-tracking-1869.md) and the [original heading benchmark](docs/rover-heading-results.md).
