import { $, icons } from "../../shared/dom.js";
import { log } from "../session/activity.js";
import { createCarTracking } from "./car-tracking.js";
import { drawRoverTrack } from "./car-overlay.js";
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

export function imageViewport(width, height) {
  return frameFit(imageSource?.frame, width, height);
}

function getFrame() {
  if (source === "demo") return null;
  return source === "images" ? imageSource.frame : readVideoFrame(video);
}

export function bindCamera(onSourceChange, draw, onImageChange) {
  const depth = bindLiveDepth(getFrame, (frame) => {
    const { observation, wheels } = carTracking.overlay;
    const geometry = tagTelemetry.roverGeometry;
    const tag = detected;
    return (ctx, width, height) => {
      drawRoverTrack(ctx, observation, geometry, frame, width, height, wheels);
      if (frame.still) drawTag(ctx, tag, frame, width, height);
    };
  });
  imageSource = bindImageSource((frame, file, replacing) => {
    resetTracking();
    detected = detectAprilTag(frame.drawable);
    tagTelemetry.update(detected, frame, performance.now());
    depth.changeImage();
    onImageChange(file, replacing);
  });
  const carStatus = $("carDetectionStatus");
  const modelControls = $("roverModels");
  const modelButtons = [...modelControls.querySelectorAll("button[data-model]")];
  let selectedModel = "yolo";
  let yoloFrameCallback = null;
  let lastYoloFrameTime = null;

  function updateCarStatus(state, observation) {
    const searching = source === "images" ? "No car detected in this image" : "Waiting for a car and its tag";
    const description = {
      waiting: "Rover tracker waiting for a frame",
      loading: "Loading rover detector",
      searching: observation.candidates.length ? "Car detected · tag unconfirmed" : searching,
      confirmed: "Rover confirmed",
      coasting: "Tag temporarily lost · following last match",
      lost: observation.candidates.length ? "Rover track lost · car unconfirmed" : "Confirmed rover track lost",
      unavailable: selectedModel === "locate"
        ? "LocateAnything unavailable · start the local service and retry"
        : "Rover detector unavailable",
    }[state];
    const backend = state === "waiting" || state === "loading" ? null : carTracking?.backend;
    const message = backend ? `${description} · ${backend}` : description;
    carStatus.dataset.state = state;
    if (carStatus.textContent !== message) carStatus.textContent = message;
    tagTelemetry.setRover(observation, getFrame(), performance.now());
    depth.refreshImageOverlay();
    draw();
  }

  const trackWith = (model, options) => createCarTracking((state, observation) => {
    if (model === selectedModel) updateCarStatus(state, observation);
  }, options);
  const trackers = {
    yolo: trackWith("yolo", {
      smoothOverlay: true,
      async loadDetector() {
        const { createRcCarDetector } = await import("../../../../vision/yolo/inference/rc-car-detector.js");
        return createRcCarDetector();
      },
    }),
    locate: trackWith("locate", {
      async loadDetector() {
        const { createLocateAnythingDetector } = await import("../../../../vision/locate-anything/locate-anything-detector.js");
        return createLocateAnythingDetector();
      },
      maxObservationAge: 2000,
      maxSampleHeight: 640,
    }),
  };
  carTracking = trackers[selectedModel];
  for (const button of modelButtons) {
    button.onclick = () => {
      const model = button.dataset.model;
      if (model === selectedModel && carStatus.dataset.state !== "unavailable") return;
      carTracking.reset();
      selectedModel = model;
      carTracking = trackers[model];
      syncYoloFrameCallback();
      if (model === "yolo" && source !== "demo") carTracking.preload();
      for (const choice of modelButtons) {
        choice.setAttribute("aria-pressed", String(choice.dataset.model === model));
      }
    };
  }

  function usesYoloVideoFrames() {
    return (source === "device" || source === "clip") && selectedModel === "yolo" &&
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
    $("markerLink").hidden = s === "demo";
    carStatus.hidden = s === "demo";
    modelControls.hidden = s === "demo";
    $("source").value = s;
    screen.classList.toggle("live", s !== "demo");
    screen.dataset.source = s;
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
    if (s !== "demo" && selectedModel === "yolo") carTracking.preload();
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
      if (frame) void carTracking.sample(getFrame, now, true);
      return;
    }
    const frameDriven = usesYoloVideoFrames();
    if (frame && frame.key !== lastFrameTime) {
      if (!frameDriven && lastFrameTime !== null && frame.key < lastFrameTime) resetTracking();
      lastFrameTime = frame.key;
      detected = detectAprilTag(frame.drawable);
      tagTelemetry.update(detected, frame, now);
      if (frameDriven) carTracking.expire(now);
      else void carTracking.sample(getFrame, now);
    } else {
      detected = tagTelemetry.refresh(now);
      carTracking.expire(now);
    }
    renderTrackingStatus();
    draw();
  }, 150);
}

export function drawCameraOverlays(ctx, width, height) {
  const frame = getFrame();
  if (!frame) return;
  if (carTracking) {
    const { observation, wheels } = carTracking.overlay;
    drawRoverTrack(ctx, observation, tagTelemetry.roverGeometry, frame, width, height, wheels);
  }
  drawTag(ctx, detected, frame, width, height);
}

export function renderTrackingStatus(roverOnline) {
  const label = $("trackLabel");
  const [state, message] = source === "demo"
    ? roverOnline ? ["simulated", "Simulated rover"] : ["offline", "Rover link offline"]
    : detected ? ["tracked", "Rover tag tracked"]
    : source === "images"
      ? ["searching", imageSource.frame ? "No rover tag in this image" : "Open images to inspect"]
      : ["searching", "Tracking lost · show rover tag"];
  label.parentElement.dataset.state = state;
  if (label.textContent !== message) label.textContent = message;
}
