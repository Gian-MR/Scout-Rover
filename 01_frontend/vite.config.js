import { defineConfig } from "vite";
import { coreMLVision } from "../vision/coreml/coreml-vision-plugin.js";

export default defineConfig({
  plugins: [coreMLVision()],
});
