/**
 * Simulated rover readings. Command and feedback use m/s and degrees.
 * A subscriber receives an initial reading and then updates every 100 ms.
 */
export function createRoverTelemetry(readCommand) {
  let feedbackSpeed = 0;
  let feedbackSteering = 0;

  return {
    subscribe(listener) {
      function publish() {
        const { online, speed, steering } = readCommand();
        feedbackSpeed += (speed - feedbackSpeed) * 0.23;
        feedbackSteering += (steering - feedbackSteering) * 0.46;
        listener({
          deviceId: "rover",
          source: "simulation",
          online,
          command: { speed, steering },
          feedback: { speed: feedbackSpeed, steering: Math.round(feedbackSteering) },
        });
      }

      publish();
      const timer = setInterval(publish, 100);
      return () => clearInterval(timer);
    },
  };
}
