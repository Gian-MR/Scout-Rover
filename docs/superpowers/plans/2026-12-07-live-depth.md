# Live camera depth implementation plan

- [x] Add a browser check for repeated paired frames and session cleanup using a synthetic device camera.
- [x] Run Depth Anything V2 Small in a separate ONNX worker. Keep one frame in flight and take the newest frame when the worker is ready.
- [x] Add an opt-in camera view with the sampled RGB frame and its relative depth map. Clear the view on source changes and surface loading or inference errors.
- [x] Verify with actual model weights, the existing station checks, and a production build.
