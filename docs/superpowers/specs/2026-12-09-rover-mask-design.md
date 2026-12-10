# Rover masks and Vision controls

Mission controls exposes YOLO MAE, Rover skeleton, Rover mask, Live depth, and AprilTag. Skeleton and mask automatically enable YOLO. Turning YOLO off stops both dependents and releases the lock. Depth and AprilTag run independently. Remove the LocateAnything service and its integration.

When a rover is confirmed, segment a padded square crop from a captured detection frame with MobileSAM on Core ML. Use the center of the detection as the prompt and its box to choose among candidate masks. Render the silhouette in camera coordinates. Keep one request in flight, clear results on unlock and source changes, and give a failed mask its own status. Live depth uses the captured camera frame for its depth comparison and draws a mask only when the frame keys match. The left image in the depth comparison accepts clicks to lock or release the rover.

Verify toggle combinations, stale results on photo changes and unlock, native model inference, and the existing camera and telemetry flows.
