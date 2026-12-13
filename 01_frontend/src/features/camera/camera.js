import { $, icons } from "../../shared/dom.js";
import { log } from "../session/activity.js";
import { createCarTracking } from "./car-tracking.js";
import { drawRoverTrack } from "./car-overlay.js";
import { createRoverMask } from "./rover-mask.js";
import { detectAprilTag } from "../../../../vision/apriltag/detect-tag.js";
import { drawTag } from "./tag-overlay.js";
import { bindLiveDepth } from "./live-depth.js";
import { bindTagTelemetry } from "./tag-telemetry.js";
import { bindImageSource } from "./image-source.js";
import { frameFit, readVideoFrame } from "./video-frame.js";
export let source = "demo";
export let detected = null;
const screen = $("screen");
export const video = $("video");
const tagTelemetry = bindTagTelemetry();
let carTracking, imageSource;
let stream = null,
  clipURL = "",
  sourceVersion = 0,
  lastFrameTime = null;
let roverMask;

export function imageViewport(width, height) {
  return frameFit(imageSource?.frame, width, height);
}

function getFrame() {
  if (source === "demo") return null;
  return source === "images" ? imageSource.frame : readVideoFrame(video);
}

export function selectCameraRover(event) {
  return selectRoverAt(event, screen, getFrame());
}

function selectRoverAt(event, surface, frame) {
  if (!frame || !carTracking) return false;
  const bounds = surface.getBoundingClientRect();
  const viewport = frameFit(frame, bounds.width, bounds.height);
  if (!viewport?.width || !viewport.height) return false;
  const x = (event.clientX - bounds.left - viewport.left) / viewport.width;
  const y = (event.clientY - bounds.top - viewport.top) / viewport.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return false;
  return carTracking.select({ x, y }, performance.now(), frame.still);
}

export function bindCamera(onSourceChange, draw, onImageChange) {
  const maskStatus = $("maskStatus");
  roverMask = createRoverMask(maskStatus, () => source, () => {
    depth.refreshImageOverlay();
    depth.refreshMaskOverlay();
    draw();
  });
  const depth = bindLiveDepth(() => roverMask.depthFrame ?? getFrame(), (frame) => {
    const { observation, wheels, heading } = frame.roverOverlay ?? carTracking.overlay;
    const geometry = tagTelemetry.roverGeometry;
    const tag = detected;
    return (ctx, width, height) => {
      roverMask.draw(ctx, frame, width, height, observation.box, true);
      if (yoloEnabled) {
        drawRoverTrack(ctx, observation, tagEnabled() ? geometry : null, frame, width, height,
          skeletonEnabled ? wheels : null, heading);
      }
      if (frame.still && tagEnabled()) drawTag(ctx, tag, frame, width, height);
    };
  }, selectRoverAt);
  const tagToggle = $("enableAprilTag");
  const markerLink = $("markerLink");
  const tagEnabled = () => tagToggle.getAttribute("aria-pressed") === "true";
  function updateTag(frame, now) {
    detected = tagEnabled() && frame ? detectAprilTag(frame.drawable) : null;
    tagTelemetry.update(detected, frame, now);
  }

  tagToggle.onclick = () => {
    tagToggle.setAttribute("aria-pressed", String(!tagEnabled()));
    const now = performance.now();
    tagTelemetry.setEnabled(tagEnabled(), now);
    markerLink.hidden = source === "demo" || !tagEnabled();
    updateTag(getFrame(), now);
    depth.refreshImageOverlay();
    draw();
  };

  imageSource = bindImageSource((frame, file, replacing) => {
    resetTracking();
    updateTag(frame, performance.now());
    depth.changeImage();
    onImageChange(file, replacing);
  });
  const carStatus = $("carDetectionStatus");
  const controls = $("visionControls");
  const yoloToggle = $("enableYolo");
  const skeletonToggle = $("enableSkeleton");
  const maskToggle = $("enableMask");
  const maskModel = $("maskModel");
  roverMask.setModel(maskModel.value);
  let yoloEnabled = true;
  let skeletonEnabled = true;
  let maskEnabled = false;
  let yoloFrameCallback = null;
  let lastYoloFrameTime = null;

  function updateCarStatus(state, observation) {
    const searching = source === "images" ? "No car detected in this image" : "Waiting for a car";
    const description = {
      waiting: "Rover tracker waiting for a frame",
      loading: "Loading rover detector",
      searching: observation.candidates.length ? "Car detected · click your rover to lock" : searching,
      confirmed: "Rover locked · click again to release",
      recovering: "Looking for the selected rover",
      lost: "Rover lost · click your rover to re-lock",
      unavailable: "Rover detector unavailable",
    }[state];
    if (!yoloEnabled) return;
    const backend = state === "waiting" || state === "loading" ? null : carTracking?.backend;
    const message = backend ? `${description} · ${backend}` : description;
    carStatus.dataset.state = state;
    if (carStatus.textContent !== message) carStatus.textContent = message;
    if (maskEnabled && !observation.box) roverMask.clear(state === "recovering");
    tagTelemetry.setRover(observation, getFrame(), performance.now());
    if (source !== "demo") renderTrackingStatus();
    depth.refreshImageOverlay();
    draw();
  }

  carTracking = createCarTracking(updateCarStatus, {
    mask: roverMask,
    redraw: draw,
    async loadDetector() {
      const { createRcCarDetector } = await import("../../../../vision/yolo/inference/rc-car-detector.js");
      return createRcCarDetector();
    },
  });

  function setSkeleton(enabled) {
    skeletonEnabled = enabled;
    skeletonToggle.setAttribute("aria-pressed", String(enabled));
    carTracking.setSkeleton(enabled);
    depth.refreshImageOverlay();
    depth.refreshMaskOverlay();
    draw();
  }

  function setMask(enabled) {
    maskEnabled = enabled;
    maskToggle.setAttribute("aria-pressed", String(enabled));
    roverMask.setEnabled(enabled);
    if (enabled) carTracking.sampleStillMask();
  }

  function setYolo(enabled) {
    yoloEnabled = enabled;
    yoloToggle.setAttribute("aria-pressed", String(enabled));
    carStatus.hidden = !enabled || source === "demo";
    carTracking.reset();
    syncYoloFrameCallback();
    if (enabled && source !== "demo") {
      updateCarStatus("waiting", carTracking.overlay.observation);
      carTracking.preload();
    } else {
      setSkeleton(false);
      setMask(false);
      tagTelemetry.setRover(carTracking.overlay.observation, getFrame(), performance.now());
      renderTrackingStatus();
      draw();
    }
  }

  yoloToggle.onclick = () => setYolo(!yoloEnabled);
  skeletonToggle.onclick = () => {
    if (!yoloEnabled) setYolo(true);
    setSkeleton(!skeletonEnabled);
  };
  maskToggle.onclick = () => {
    if (!yoloEnabled) setYolo(true);
    setMask(!maskEnabled);
  };
  maskModel.onchange = () => {
    roverMask.setModel(maskModel.value);
    if (maskEnabled) carTracking.sampleStillMask();
  };

  function usesYoloVideoFrames() {
    return (source === "device" || source === "clip") && yoloEnabled &&
      typeof video.requestVideoFrameCallback === "function";
  }

  function syncYoloFrameCallback() {
    if (source === "demo" || document.hidden || !usesYoloVideoFrames()) {
      if (yoloFrameCallback !== null) video.cancelVideoFrameCallback(yoloFrameCallback);
      yoloFrameCallback = lastYoloFrameTime = null;
    } else if (yoloFrameCallback === null) {
      yoloFrameCallback = video.requestVideoFrameCallback(sampleYoloFrame);
    }
  }

  function sampleYoloFrame(_now, { mediaTime }) {
    yoloFrameCallback = null;
    syncYoloFrameCallback();
    if (yoloFrameCallback === null || video.seeking || mediaTime === lastYoloFrameTime) return;
    if (lastYoloFrameTime !== null && mediaTime < lastYoloFrameTime) resetTracking();
    lastYoloFrameTime = mediaTime;
    void carTracking.sample(getFrame, performance.now());
  }

  function resetTracking() {
    detected = lastFrameTime = lastYoloFrameTime = null;
    carTracking.reset();
    roverMask.clear();
    tagTelemetry.resetObservation(performance.now());
  }

  function release() {
    resetTracking();
    imageSource.setActive(false);
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.pause();
    video.srcObject = null;
    video.removeAttribute("src");
    video.load();
    if (clipURL) URL.revokeObjectURL(clipURL);
    clipURL = "";
  }
  function showSource(s) {
    release();
    source = s;
    depth.changeSource(s);
    imageSource.setActive(s === "images");
    syncYoloFrameCallback();
    tagTelemetry.changeSource(s);
    markerLink.hidden = s === "demo" || !tagEnabled();
    carStatus.hidden = s === "demo" || !yoloEnabled;
    controls.hidden = s === "demo";
    maskStatus.hidden = s === "demo" || !maskEnabled;
    $("source").value = s;
    screen.classList.toggle("live", s !== "demo");
    screen.dataset.source = s;
    screen.setAttribute("aria-label", s === "demo"
      ? "Course view. Click to place a goal. Use arrow keys and Enter to place with keyboard."
      : "Camera view. Click or tap a detected car to lock the rover. Use arrow keys and Enter to place an annotation.");
    $("feed").textContent = {
      demo: "2D SIMULATION",
      device: "DEVICE CAMERA",
      clip: "VIDEO REPLAY",
      images: "IMAGES",
    }[s];
    $("orientation").hidden = s !== "demo";
    $("frameLabel").textContent =
      s === "demo" ? "20 × 12 M / OVERHEAD" : s === "images" ? "IMAGE / MANUAL OVERLAY" : "CAMERA / MANUAL OVERLAY";
    onSourceChange();
  }
  async function changeSource(s, f) {
    const version = ++sourceVersion;
    showSource(s);
    if (s !== "demo" && yoloEnabled) carTracking.preload();
    try {
      if (s === "device") {
        const media = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (version !== sourceVersion) {
          media.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = media;
        video.srcObject = stream;
      }
      if (s === "clip") {
        clipURL = URL.createObjectURL(f);
        video.src = clipURL;
        video.loop = true;
      }
      if (s === "device" || s === "clip") await video.play();
      if (version === sourceVersion)
        log("Camera source changed to " + $("feed").textContent.toLowerCase());
    } catch {
      if (version !== sourceVersion) return;
      showSource("demo");
      $("hint").textContent =
        "Camera unavailable. Check permission or choose a video file.";
      log("Camera unavailable · simulated feed restored");
    }
  }
  $("source").onchange = (e) => {
    if (e.target.value === "clip") {
      $("source").value = source;
      $("file").click();
    } else changeSource(e.target.value);
  };
  $("file").onchange = () => {
    const f = $("file").files[0];
    if (f) changeSource("clip", f);
    $("file").value = "";
  };
  const viewer = screen.parentElement;
  const expand = $("expand");
  const overview = $("overview");
  const fullscreenTelemetry = $("fullscreenTelemetry");
  const missionControls = $("missionControls");
  const telemetryPanels = $("telemetryPanels");
  const aprilTagPanel = $("aprilTagTelemetry");
  const vehiclePanel = telemetryPanels.firstElementChild;
  let expandedInPage = false;

  function syncFullscreen() {
    const expanded = document.fullscreenElement === viewer || expandedInPage;
    if (expanded === !fullscreenTelemetry.hidden) return;
    const restoreFocus = !expanded && fullscreenTelemetry.contains(document.activeElement);
    if (expanded && source !== "demo") telemetryPanels.prepend(aprilTagPanel);
    if (!expanded && telemetryPanels.firstElementChild === aprilTagPanel) vehiclePanel.after(aprilTagPanel);
    (expanded ? fullscreenTelemetry : overview).append(telemetryPanels);
    if (expanded) fullscreenTelemetry.prepend(missionControls);
    else viewer.after(missionControls);
    fullscreenTelemetry.hidden = !expanded;
    viewer.classList.toggle("is-expanded", expanded);
    expand.title = expanded ? "Exit fullscreen" : "Expand camera";
    expand.setAttribute("aria-label", expand.title);
    expand.querySelector("[data-icon]").dataset.icon = expanded ? "minimize" : "maximize";
    icons(expand);
    if (restoreFocus) expand.focus({ preventScroll: true });
  }

  async function toggleFullscreen() {
    if (expandedInPage) {
      expandedInPage = false;
      syncFullscreen();
      return;
    }
    if (document.fullscreenElement === viewer) {
      await document.exitFullscreen();
      return;
    }
    try {
      await viewer.requestFullscreen();
    } catch {
      expandedInPage = true;
      syncFullscreen();
    }
  }

  document.addEventListener("fullscreenchange", syncFullscreen);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && expandedInPage) {
      expandedInPage = false;
      syncFullscreen();
      return;
    }
    if (
      event.key.toLowerCase() !== "f" || event.defaultPrevented || event.repeat ||
      event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
      event.target?.isContentEditable || event.target?.closest?.("input, textarea, select")
    ) return;
    event.preventDefault();
    void toggleFullscreen();
  });
  expand.onclick = toggleFullscreen;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && source !== "images") resetTracking();
    syncYoloFrameCallback();
  });
  function resetVideoTracking() {
    if (source === "device" || source === "clip") resetTracking();
  }
  video.addEventListener("seeking", resetVideoTracking);
  video.addEventListener("resize", resetVideoTracking);
  setInterval(() => {
    if (source === "demo" || document.hidden) return;
    const now = performance.now();
    const frame = getFrame();
    if (source === "images") {
      if (frame && yoloEnabled) void carTracking.sample(getFrame, now, true);
      return;
    }
    const frameDriven = usesYoloVideoFrames();
    if (frame && frame.key !== lastFrameTime) {
      if (!frameDriven && lastFrameTime !== null && frame.key < lastFrameTime) resetTracking();
      lastFrameTime = frame.key;
      if (tagEnabled()) updateTag(frame, now);
      if (yoloEnabled) {
        if (frameDriven) carTracking.expire(now);
        else void carTracking.sample(getFrame, now);
      }
    } else {
      if (tagEnabled()) detected = tagTelemetry.refresh(now);
      if (yoloEnabled) carTracking.expire(now);
    }
    renderTrackingStatus();
    draw();
  }, 150);
}

export function drawCameraOverlays(ctx, width, height) {
  const frame = getFrame();
  if (!frame) return;
  if (carTracking) {
    const { observation, wheels, heading } = carTracking.overlay;
    roverMask.draw(ctx, frame, width, height, observation.box, false, carTracking.position);
    drawRoverTrack(ctx, observation, tagTelemetry.roverGeometry, frame, width, height, wheels, heading);
  }
  drawTag(ctx, detected, frame, width, height);
}

export function renderTrackingStatus(roverOnline) {
  const label = $("trackLabel");
  const observation = carTracking?.overlay.observation;
  const [state, message] = source === "demo"
    ? roverOnline ? ["simulated", "Simulated rover"] : ["offline", "Rover link offline"]
    : observation?.box ? ["tracked", "Tracking rover"]
    : observation?.state === "recovering" ? ["searching", "Recovering lock"]
    : ["searching", "No rover lock"];
  label.parentElement.dataset.state = state;
  if (label.textContent !== message) label.textContent = message;
}
