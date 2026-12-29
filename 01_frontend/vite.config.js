import { defineConfig } from "vite";
import { coreMLVision } from "../vision/coreml/coreml-vision-plugin.js";
import { gridVision } from "../vision/mapping/grid-plugin.js";

export default defineConfig({
  plugins: [coreMLVision(), gridVision()],
});
