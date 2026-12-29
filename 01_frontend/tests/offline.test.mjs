import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeModels, verifyAsset } from "../../vision/model-assets.js";

test("a cold cache leaves depth and masks unavailable but the bundled detector usable", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "scout-empty-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const task of ["depth", "mask", "mask-edgesam"]) {
    await assert.rejects(nativeModels(task, root), /vision:prepare/);
  }
  const [detector] = await nativeModels("yolo", root);
  assert.match(detector, /mae148-v5.mlpackage$/);
});

test("a damaged model fails verification even if all paths exist", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "scout-bad-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "bad.onnx");
  await writeFile(file, "abc");
  const digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  await verifyAsset(file, digest);
  await writeFile(file, "abcx");
  await assert.rejects(verifyAsset(file, digest), /checksum/);
});
