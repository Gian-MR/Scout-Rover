# Scout-Rover

Start the web app with `npm run dev`. Choose **Device camera**, open a video file, or select **Images**, then open the **Vision** panel in **Mission controls**.

**YOLO MAE** uses Core ML for inference on Apple Silicon through the local Vite server. The camera status shows the active backend. Browser CPU inference is used if the native service is unavailable.

**Rover skeleton** draws the estimated wheel positions. Turn on **Rover mask**, then click a detected RC car to lock it and see its silhouette. When Live depth is on, click the car in the original image on the left. Either toggle enables YOLO MAE automatically. Turning YOLO MAE off releases the lock and turns off both dependent features.

Use **Mask model** under **Vision** to switch between MobileSAM (the default) and EdgeSAM-3x while the rover is locked. EdgeSAM-3x uses the pretrained weights with extra cleanup for smooth, reflective backgrounds. Both run on Core ML alongside the other enabled features with a 0 ms sampling interval and one mask request at a time. Run the station locally on Apple Silicon with Xcode selected. Vite downloads and caches each model on first use. [MobileSAM Core ML packages](https://huggingface.co/mlboydaisuke/MobileSAM-CoreML) · [EdgeSAM-3x Core ML packages](https://github.com/chongzhou96/EdgeSAM#checkpoints)

**AprilTag** enables tag detection and telemetry.

Select **Live depth** in **Mission controls** to see relative depth for the current camera feed, video, or image. On Apple Silicon, the local Vite server downloads and caches Apple’s Depth Anything V2 Small FP16 model on first use, builds the runner with the Xcode toolchain, and runs inference with Core ML. Core ML chooses among the Neural Engine, GPU, and CPU. If the native runner is unavailable, the browser downloads its ONNX weights and runs inference locally in a worker. The left pane shows the exact frame used for the depth map on the right. Yellow indicates nearer surfaces and purple indicates farther surfaces within the same frame. The estimates are relative. Depth updates at the model's inference rate while the camera keeps streaming.

## Inspect photos

Choose **Images** in the camera source dropdown. Use **Open images…** for one or more photos or **Open folder…** to include images in its subfolders. Use **Previous** and **Next** to move through the set. JPEG, PNG, and WebP are examples of formats the browser can open.

Enabled vision features analyze each photo when it opens. The rover mask starts when you lock onto a detected car in the photo. With **Live depth** on, each photo gets its own relative-depth map. Rover detections, goal markers, and obstacles stay associated with the photo while the set is open.
