// Record the complete built station including dynamically loaded workers,
// browser runtimes, fonts and public assets, alongside native model hashes.
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import models from "./model-hashes.json" with { type: "json" };

const root = "01_frontend/dist";
const files = {};
for (const name of (await readdir(root, { recursive: true, withFileTypes: true }))) {
  if (!name.isFile()) continue;
  const path = join(name.parentPath, name.name);
  const contents = await readFile(path);
  files[path.slice(root.length + 1)] = {
    bytes: contents.length,
    sha256: createHash("sha256").update(contents).digest("hex"),
  };
}
for (const [model, digest] of Object.entries(models.browser)) {
  if (!Object.values(files).some((file) => file.sha256 === digest)) {
    throw new Error(`Missing or damaged ${model}. Run npm run vision:prepare and rebuild.`);
  }
}
await mkdir("test-results", { recursive: true });
await writeFile("test-results/asset-inventory.json", JSON.stringify({ models, files }, null, 2));
console.log(`Inventoried ${Object.keys(files).length} local files in test-results/asset-inventory.json`);
