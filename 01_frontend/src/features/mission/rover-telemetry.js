/** Publish the model's command and feedback in m/s and degrees every 100 ms. */
export function createRoverTelemetry(readModel) {
  return {
    subscribe(listener) {
      const publish = () => listener({ deviceId: "rover", source: "simulation", ...readModel() });
      publish();
      const timer = setInterval(publish, 100);
      return () => clearInterval(timer);
    },
  };
}
