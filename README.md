# Scout-Rover

Start the web app with `npm run dev`. Choose **Device camera** or open a video file, then select **YOLO MAE** or **LocateAnything** in the **Mission controls** sidebar.

To use LocateAnything on an Apple Silicon Mac, run `npm run vision:locate` in a second terminal. It loads the MLX checkpoint from the Hugging Face cache and downloads it on first use if needed. Camera frames go to the local service on the Mac running Vite. The live model runs in Fast Mode with the prompt `RC buggy with a black-and-white square marker on top`. If the service was unavailable, click **LocateAnything** again after it starts.

Choose **Device camera** or open a video file and select **Live depth** below the camera. The browser downloads the Depth Anything V2 Small weights on first use and runs inference locally in a worker. The left pane shows the exact frame used for the depth map on the right. Yellow indicates nearer surfaces and purple indicates farther surfaces within the same frame. The estimates are relative. Depth updates at the model's inference rate while the camera keeps streaming.
