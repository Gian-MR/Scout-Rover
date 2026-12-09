import { defineConfig } from "vite";
import { coreMLVision } from "../vision/coreml/coreml-vision-plugin.js";

export default defineConfig({
  plugins: [coreMLVision()],
  server: {
    proxy: {
      "/api/vision/locate-anything": "http://127.0.0.1:8765",
    },
  },
});
