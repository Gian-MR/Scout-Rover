# Images Camera Source Implementation Plan

> For agentic workers, use Superpowers executing-plans to implement the steps in order.

**Goal** — Add an Images source to the camera dropdown so users can select one photo, several photos, or a folder, and inspect each photo with the existing camera tools.

**Architecture** — Pass the selected photo through the same frame interface as device camera and video replay. Give still frames stable identities and keep their results visible while selected. Keep media capture, video playback, and the existing model backends in place.

**Tech stack** — Vite, native file inputs and image decoding, canvas, the existing AprilTag, YOLO MAE, LocateAnything and LiveDepth pipelines, and Playwright.

## User-facing behavior

- Add **Images** to the camera source dropdown. In this mode show **Open images…** and **Open folder…**. The file picker accepts a single image or multiple images. Folder import includes image candidates inside subfolders.
- Open the first readable image. Sort by relative path for folders and filename for loose files, with numeric ordering such as `photo2.jpg` before `photo10.jpg`. Replace the set on a successful new import. Cancelling either picker leaves the selected image and set available.
- Put **Previous**, **Next**, the filename, and the position (for example, **2 of 12**) in a toolbar below the frame/depth comparison inside the viewer, so the controls remain available in fullscreen and with LiveDepth enabled. Disable navigation at the ends. Use ordinary focusable buttons so existing arrow-key goal and barrier placement still works.
- Run AprilTag and the selected rover detector when the selected image changes. Switching models on the same image starts a fresh detection. Keep the result in view until the photo or model changes. When LiveDepth is on, compute relative depth once per displayed image and keep the original/depth pair visible. Use the existing model choices and LocateAnything service configuration.
- Display useful messages for empty selections, unsupported/corrupt files, and loading. Skip unreadable files in the direction of travel. Keep the last successfully displayed image if a replacement contains no readable images. Leaving Images clears the imported set. Document direct browser decoding support, such as JPEG, PNG and WebP.

## Files and responsibilities

| Path | Change |
| --- | --- |
| `01_frontend/index.html`, `01_frontend/src/style.css` | Source menu option, file inputs, photo toolbar and fitted image layer |
| `01_frontend/src/features/camera/image-source.js` | File ordering, decode and selection lifecycle |
| `01_frontend/src/features/camera/video-frame.js` | Common frame descriptor and contain-fit geometry |
| `01_frontend/src/features/camera/camera.js` | Source transitions and still-frame scheduling |
| `01_frontend/src/features/camera/car-tracking.js`, `car-overlay.js`, `tag-overlay.js`, `tag-telemetry.js` (all under the camera directory above) | Shared media dimensions and still result lifetime |
| `01_frontend/src/features/camera/live-depth.js` | Still-frame sampling and stale-result checks |
| `01_frontend/src/features/mission/mission.js` | Scope manual annotations to the displayed image |
| `01_frontend/tests/image-source.mjs`, `README.md` | Browser regression and usage instructions |

### Task 1 — File selection and navigation

- [ ] Add a Playwright regression using the pattern in `01_frontend/tests/live-depth.mjs`. Use programmatically generated solid-color PNGs to make it easy to distinguish the current frame in later tests. Start with this setup and assertions:

```js
const png = async (color) => Buffer.from(await page.evaluate((color) => {
  const canvas = document.createElement("canvas");
  canvas.width = 32;
  canvas.height = 24;
  const context = canvas.getContext("2d");
  context.fillStyle = color;
  context.fillRect(0, 0, canvas.width, canvas.height);
  return canvas.toDataURL().split(",")[1];
}, color), "base64");

await page.locator("#source").selectOption("images");
const files = page.locator("#imageFiles");
await files.setInputFiles([
  { name: "photo10.png", mimeType: "image/png", buffer: await png("blue") },
  { name: "photo2.png", mimeType: "image/png", buffer: await png("red") },
]);
const position = page.locator("#imagePosition");
await position.filter({ hasText: /^photo2\.png · 1 of 2$/ }).waitFor();
await page.getByRole("button", { name: "Next image" }).click();
await position.filter({ hasText: /^photo10\.png · 2 of 2$/ }).waitFor();
```

- [ ] Run `npm run dev -- --port 5178` in one terminal and `node 01_frontend/tests/image-source.mjs` in another. Expect the first run to fail because Images is missing.
- [ ] Add the option and a hidden toolbar with the following markup after the depth comparison and before the view bar. Style it to wrap on narrow screens and give long filenames room to truncate visually while keeping the accessible name intact. Add a `<canvas id="stillImage" role="img" hidden></canvas>` immediately below the video element and before the overlay canvas. Give it the same contained positioning as the video and show it only after a successful decode in Images mode. Keep the viewport blank when no image is ready.

```html
<option value="images">Images</option>
```

```html
<div id="imageToolbar" role="group" aria-label="Image source" hidden>
  <button id="openImages" type="button">Open images…</button>
  <button id="openImageFolder" type="button">Open folder…</button>
  <button id="previousImage" type="button" aria-label="Previous image" disabled>Previous</button>
  <span id="imagePosition" role="status"></span>
  <button id="nextImage" type="button" aria-label="Next image" disabled>Next</button>
  <span id="imageStatus" role="status"></span>
</div>
<input id="imageFiles" type="file" accept="image/*" multiple hidden>
<input id="imageFolder" type="file" webkitdirectory multiple hidden>
```

- [ ] Implement `bindImageSource(onFrameChange)` returning `setActive(active)` and a `frame` getter. Wire the two buttons to their inputs. Copy each FileList before clearing its input so selecting the same image again works. An empty file-input event leaves the existing selection alone. Filter candidates and sort a fresh copy.

```js
const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const pathOf = (file) => file.webkitRelativePath || file.name;
const candidate = (file) => file.type.startsWith("image/") ||
  /\.(avif|bmp|gif|heic|heif|jpe?g|png|webp)$/i.test(file.name);

const entries = Array.from(fileList).filter(candidate)
  .sort((a, b) => order.compare(pathOf(a), pathOf(b)));
```

- [ ] Decode one candidate at a time with an object URL and a detached `Image`. On success, draw once to a fresh canvas at the decoded image’s natural dimensions. Replace the displayed canvas, transfer its ID, and set its accessible label to the filename. Publish that exact canvas as the frame drawable. This freezes animated image formats to the same pixels the detectors analyze. Keep the previously displayed canvas and queue during replacement attempts. Use a monotonically increasing request number to reject slow decodes after a newer request or source switch, and revoke every image object URL in a `finally` block after decoding and copying its pixels. Report when no images can be added or no further readable image exists in the requested direction. Disable navigation while a decode is pending and re-enable according to the current index. Read the filename from `File.name`, write all names with `textContent`, and use the file object as the session-local annotation key.
- [ ] In `camera.js`, let Images use the existing source-change cleanup, but restrict video playback and callbacks to Device camera and Video replay. Set `screen.dataset.source` for the media layer and use **IMAGES** in the feed label. Search status should distinguish the empty image picker state from a photo with no visible rover tag.
- [ ] Extend the regression with a temporary folder containing nested images, a text file and a corrupt PNG. Set `#imageFolder` to the folder path, verify ordering and skipping, and verify that reselecting Files, switching back to simulation, and displaying a single file behave as specified.

### Task 2 — Run the existing detectors on a stable still frame

- [ ] Export `readVideoFrame(video)` from `video-frame.js`. Return `null` for a frame that cannot be sampled. Use the same shape for the descriptor published by the image source, with a unique incrementing key on each successful selection and natural image dimensions.

```js
export function readVideoFrame(video) {
  if (video.readyState < 2 || video.seeking || !video.videoWidth || !video.videoHeight) return null;
  return {
    drawable: video,
    width: video.videoWidth,
    height: video.videoHeight,
    key: video.currentTime,
    still: false,
  };
}
```

- [ ] Update the contain-fit helper, tag and rover overlays, and calibration code to consume frame width and height. Implement `getFrame()` in `camera.js` using the still getter or `readVideoFrame(video)` as appropriate. Call `detectAprilTag(frame.drawable)` and supply the frame dimensions to telemetry. Retain the current still dimensions in telemetry even when no tag is found, so applying calibration after import evaluates the selected frame. Recompute position and footprint from the stored tag on calibration changes. Keep calibration applied across photos within one source session and report aspect-ratio mismatches.
- [ ] Change the tracker entry point to `sample(getFrame, now)`. Read the descriptor after model initialization to preserve the existing behavior of sampling the newest ready video frame. Use its key for deduplication and `context.drawImage(frame.drawable, 0, 0, width, height)` for the snapshot. Keep the generation check and abort behavior through reset. For images, bypass video age and sampling-interval gates, skip association expiration, and use the image key to deduplicate successful/started inference. Leave a newer image eligible for the next poll when the previous generation is still in flight.
- [ ] Make the 150 ms camera loop branch for Images before the video path. For a new still key, scan AprilTag once and update telemetry. On each tick with a ready still, submit it to the tracker, which deduplicates by key and can retry once an older request releases the single in-flight slot. Reset both tag and rover observations on image change. On model changes or a retry after an unavailable model, reset the selected tracker's sample key so it can process the current still. Ensure the visibility handler leaves stored still results available and the visible loop resumes pending work.
- [ ] Use a Playwright route for `**/api/vision/locate-anything` returning a known box. Delay the first reply, navigate, then assert that only the selected photo can update the overlay and the new image is analyzed once. Include switching between YOLO and LocateAnything, a response after switching back to simulation, and a tagged photo held longer than the video observation expiry. Use a real YOLO model in the end-to-end run to verify the reused detector path.

### Task 3 — LiveDepth and manual overlays

- [ ] Change the LiveDepth binding to use `getFrame()`. Snapshot the current drawable and keep the submitted descriptor through the Core ML fetch or browser-worker response. Keep one inference in flight. Reset rendered canvases and reveal the base image immediately when the photo changes while leaving LiveDepth enabled. Keep the existing worker alive within the Images session. A late response for an earlier still should release the slot and schedule the current frame.

```js
function canPresent(current, submitted) {
  if (active !== current) return false;
  if (!submitted.still) return true;
  const frame = getFrame();
  return frame?.still === true && frame.key === submitted.key;
}
```

- [ ] Apply that guard before either backend publishes its result. Associate the worker response with its single outstanding descriptor. Clear the submitted key when falling back to the browser backend so it can process the same photo, and when a Core ML 429 requires retry and the descriptor is still current. If there is no new still to sample, leave the result displayed and schedule again on photo change or visibility restoration. Preserve the existing video polling path. Refresh the original-image overlay from the current still observation if detector results arrive after depth, without rerunning depth or drawing results onto a different still key. Source changes or disabling the toggle abort the active request and terminate the worker as today.
- [ ] Handle image-frame changes in `mission.js` through a separate callback from the existing source-changed callback. Use a session-local `Map` keyed by the File object for manual goals and barriers. Snapshot the previous photo's annotations on navigation and restore those of the selected photo. Clear the map on successful replacement and leaving Images. Set manual drawing and pointer hit testing to the same contained image bounds in Images mode, using the fit helper from Task 2. Preserve the existing video annotation coordinate behavior. Clear any in-progress drag or keyboard anchor on navigation.
- [ ] In the image browser regression, route `**/api/vision/depth` and return a small Float32 depth map with valid dimension headers. Verify one successful request for the held photo, navigation while a request is pending, and an updated original canvas whose pixel color matches the new photo. Check that Next and Previous work while depth is showing and in fullscreen. Verify that a manual annotation reappears when navigating back, and that letterbox clicks do not place a goal outside the photo.

### Task 4 — Verify the normal workflow

- [ ] Add a short README section covering both pickers, navigation, supported browser image formats, and model selection. Link the existing local LocateAnything setup from that section. LiveDepth continues to show relative depth.
- [ ] With Vite serving on port 5178, run `node 01_frontend/tests/image-source.mjs`, `npm test`, and `npm run build`. Expect zero failures. Run `node 01_frontend/tests/live-depth.mjs` to verify repeated live frames and source cleanup. Run it with `DEPTH_BACKEND=wasm` to verify the browser path when the model is available.
- [ ] With the real model services available, open a photo with a rover and AprilTag. Verify YOLO MAE, LocateAnything and a real relative-depth map from the same photo. Navigate to a differently sized photo and back, then select a video and the device camera. Confirm the right content and overlays are shown after each change, including at mobile width. Record which model backends actually ran.
