# Scout-Rover

Start the web app with `npm run dev`. Choose **Device camera**, open a video file, or select **Images**, then select **YOLO MAE** or **LocateAnything** in the **Mission controls** sidebar.

**YOLO MAE** uses Core ML for inference on Apple Silicon through the local Vite server. The camera status shows the active backend. Browser CPU inference is used if the native service is unavailable.

To use LocateAnything on an Apple Silicon Mac, run `npm run vision:locate` in a second terminal. It loads the MLX checkpoint from the Hugging Face cache and downloads it on first use if needed. Camera frames go to the local service on the Mac running Vite. The live model runs in Fast Mode with the prompt `RC buggy with a black-and-white square marker on top`. If the service was unavailable, click **LocateAnything** again after it starts.

Select **Live depth** in **Mission controls** to see relative depth for the current camera feed, video, or image. On Apple Silicon, the local Vite server downloads and caches Apple’s Depth Anything V2 Small FP16 model on first use, builds the runner with the Xcode toolchain, and runs inference with Core ML. Core ML chooses among the Neural Engine, GPU, and CPU. If the native runner is unavailable, the browser downloads its ONNX weights and runs inference locally in a worker. The left pane shows the exact frame used for the depth map on the right. Yellow indicates nearer surfaces and purple indicates farther surfaces within the same frame. The estimates are relative. Depth updates at the model's inference rate while the camera keeps streaming.

## Inspect photos

Choose **Images** in the camera source dropdown. Use **Open images…** for one or more photos or **Open folder…** to include images in its subfolders. Use **Previous** and **Next** to move through the set. JPEG, PNG, and WebP are examples of formats the browser can open.

AprilTag and the selected rover model analyze each photo when it opens. LocateAnything uses the local service described above. With **Live depth** on, each photo gets its own relative-depth map. Rover detections, goal markers, and obstacles stay associated with the photo while the set is open.
