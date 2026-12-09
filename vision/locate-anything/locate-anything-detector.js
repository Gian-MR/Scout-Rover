export function createLocateAnythingDetector() {
  return {
    async detect(frame, signal) {
      const image = await new Promise((resolve) => frame.toBlob(resolve, "image/jpeg", 0.9));
      if (!image) throw new Error("Could not encode the camera frame.");
      const response = await fetch("/api/vision/locate-anything", {
        method: "POST",
        body: image,
        signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      });
      if (!response.ok) throw new Error("The LocateAnything camera service is unavailable.");
      const { boxes } = await response.json();
      return boxes;
    },
  };
}
