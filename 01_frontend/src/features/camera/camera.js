import { bindProfiles } from "./profile-panel.js";
import { bindSessionPanel } from "../session/session-panel.js";
import { createFrameTimeline } from "../../../../shared/protocol/frame.js";
import { $, icons } from "../../shared/dom.js";
import { log } from "../session/activity.js";
import { createCarTracking } from "./car-tracking.js";
import { drawRoverTrack } from "./car-overlay.js";
import { createRoverMask } from "./rover-mask.js";
import { detectAprilTag } from "../../../../vision/apriltag/detect-tag.js";
import { drawTag } from "./tag-overlay.js";
import { bindLiveDepth } from "./live-depth.js";
import { bindTagTelemetry } from "./tag-telemetry.js";
import { bindFloorMap } from "./floor-map.js";
import { bindImageSource } from "./image-source.js";
import { bindVideoPlayback } from "./video-playback.js";
import { frameFit, readVideoFrame } from "./video-frame.js";
export let source = "demo";
export let detected = null;
let timeline, session;
const screen = $("screen");
export const video = $("video");
// Lock, heading and mask ages must stop advancing while a clip is paused.
const trackingClock = { now: () => source === "clip" ? video.currentTime * 1000 : performance.now() };
const tagTelemetry = bindTagTelemetry();
let carTracking, floor, imageSource, profiles;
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
  return source === "images" ? timeline.identify(imageSource.frame) : readVideoFrame(video, timeline);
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
  const handled = carTracking.select({ x, y }, trackingClock.now(), frame.still);
  if (handled) session.observe(frame, "selection", { state: carTracking.overlay.observation.state }, { x, y });
  return handled;
}

export function bindCamera(onSourceChange, draw, onImageChange) {
  video.addEventListener("resize", () => {
    if ((source === "device" || source === "clip") && video.videoWidth && video.videoHeight) {
      screen.style.setProperty("--media-ratio", video.videoWidth / video.videoHeight);
    }
  });
  let yoloEnabled = true;
  session = bindSessionPanel(video);
  timeline = createFrameTimeline(crypto.randomUUID(), source, undefined, (frame) => session.capture(frame, yoloEnabled));
  profiles = bindProfiles(session.observe, (profile) => {
    carTracking.setProfile(profile);
    depth.refreshImageOverlay();
    draw();
  });
  const playback = bindVideoPlayback(video);
  floor = bindFloorMap({
    clock: trackingClock,
    isReplay: () => source === "clip",
    pause() {
      const playing = !video.paused;
      video.pause();
      return playing;
    },
    play: () => void video.play().catch(() => {}),
    redraw: draw,
  });
  const maskStatus = $("maskStatus");
  roverMask = createRoverMask(maskStatus, () => source, () => {
    depth.refreshImageOverlay();
    depth.refreshMaskOverlay();
    draw();
  }, trackingClock, session.observe, profiles);
  const depth = bindLiveDepth(() => roverMask.depthFrame ?? getFrame(), (frame) => {
    const { observation, wheels, heading } = frame.roverOverlay ?? carTracking.overlay;
    const geometry = tagTelemetry.roverGeometry;
    const tag = detected;
    return (ctx, width, height) => {
      roverMask.draw(ctx, frame, width, height, observation.box, true);
      if (yoloEnabled) {
        drawRoverTrack(ctx, observation, tagEnabled() ? geometry : null, frame, width, height,
          skeletonEnabled ? wheels : null, heading, carTracking.profileName);
      }
      if (frame.still && tagEnabled()) drawTag(ctx, tag, frame, width, height);
    };
  }, selectRoverAt, session.observe);
  const tagToggle = $("enableAprilTag");
  const markerLink = $("markerLink");
  const tagEnabled = () => tagToggle.getAttribute("aria-pressed") === "true";
  function updateTag(frame, now) {
    detected = tagEnabled() && frame ? detectAprilTag(frame.drawable) : null;
    if (tagEnabled() && frame) session.observe(frame, "tag", { model: "36h11", found: !!detected }, detected);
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
    screen.style.setProperty("--media-ratio", frame.width / frame.height);
    resetTracking();
    updateTag(timeline.identify(frame), performance.now());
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
  let skeletonEnabled = true;
  let maskEnabled = false;
  let videoFrameCallback = null;
  let lastMediaTime = null;

  function updateCarStatus(state, observation, sampledAt, hasSkeleton) {
    profiles.track(state, getFrame(), observation.box, carTracking?.paint);
    if (source === "clip") playback.observe(state, sampledAt, hasSkeleton);
    const searching = source === "images" ? "No car detected in this image" : "Waiting for a car";
    const description = {
      waiting: "Rover tracker waiting for a frame",
      loading: "Loading rover detector",
      searching: carTracking?.restoring ? "Looking for your rover · click a car to override" :
        observation.candidates.length ? "Car detected · click your rover to lock" : searching,
      confirmed: "Rover locked · click again to release",
      recovering: "Looking for the selected rover",
      lost: "Rover lost · still looking · click a car to override",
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
    observe: session.observe,
    onSelectionChange: profiles.release,
    onDetections: (sample) => {
      if (source === "device" || source === "clip") floor.onDetections(sample);
    },
    clock: trackingClock,
    isReplay: () => source === "clip",
    isPaused: () => source === "clip" && video.paused,
    mask: roverMask,
    paint: profiles.paint,
    redraw: draw,
    async loadDetector() {
      const { createRcCarDetector } = await import("../../../../vision/yolo/inference/rc-car-detector.js");
      return createRcCarDetector();
    },
  });

  function setSkeleton(enabled) {
    if (!enabled && source === "clip" && carStatus.dataset.state === "confirmed") {
      playback.observe("confirmed", trackingClock.now(), null);
    }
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
    floor.interrupt();
    floor.setVisible(enabled && (source === "device" || source === "clip"));
    syncVideoFrameCallback();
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

  function usesVideoFrames() {
    return (source === "device" || source === "clip") &&
      typeof video.requestVideoFrameCallback === "function";
  }

  function syncVideoFrameCallback() {
    if (source === "demo" || document.hidden || !usesVideoFrames()) {
      if (videoFrameCallback !== null) video.cancelVideoFrameCallback(videoFrameCallback);
      videoFrameCallback = lastMediaTime = null;
    } else if (videoFrameCallback === null) {
      videoFrameCallback = video.requestVideoFrameCallback(sampleVideoFrame);
    }
  }

  function sampleVideoFrame(_now, metadata) {
    const { mediaTime } = metadata;
    videoFrameCallback = null;
    syncVideoFrameCallback();
    if (videoFrameCallback === null || video.seeking) return;
    if (lastMediaTime !== null && mediaTime < lastMediaTime) resetVideoTracking();
    lastMediaTime = mediaTime;
    readVideoFrame(video, timeline, metadata);
    if (yoloEnabled) void carTracking.sample(getFrame, trackingClock.now());
  }

  function resetTracking(keepSelection = false) {
    timeline.reset(source);
    detected = lastFrameTime = lastMediaTime = null;
    floor.interrupt();
    carTracking.reset({ keepSelection });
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
    playback.setClip(null);
    if (clipURL) URL.revokeObjectURL(clipURL);
    clipURL = "";
  }
  const videoInput = $("file");
  const videoList = $("videoList");
  const videoStatus = $("videoStatus");
  const clipOption = $("source").querySelector('option[value="clip"]');
  const openLabel = clipOption.textContent;
  let clips = [];

  function showSource(s) {
    profiles.changeSource(s);
    session.changeSource(s);
    release();
    floor.clear();
    source = s;
    floor.setVisible(yoloEnabled && (s === "device" || s === "clip"));
    screen.style.removeProperty("--media-ratio");
    timeline.reset(s);
    $("videoToolbar").hidden = s !== "clip";
    clipOption.textContent = s === "clip" ? "Video replay" : openLabel;
    videoStatus.hidden = true;
    if (s !== "clip") {
      clips = [];
      videoList.replaceChildren();
    }
    depth.changeSource(s);
    imageSource.setActive(s === "images");
    syncVideoFrameCallback();
    tagTelemetry.changeSource(s);
    markerLink.hidden = s === "demo" || !tagEnabled();
    carStatus.hidden = s === "demo" || !yoloEnabled;
    controls.hidden = s === "demo";
    maskStatus.hidden = s === "demo" || !maskEnabled;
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
  function restoreSimulation(hint, reason) {
    showSource("demo");
    $("hint").textContent = hint;
    log(reason + " · simulated feed restored");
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
        stream.getVideoTracks()[0].addEventListener("ended", () => {
          if (version !== sourceVersion) return;
          // A pending play() must not report this again.
          sourceVersion++;
          restoreSimulation("Camera disconnected. Reconnect it or check permission, then select it again.",
            "Camera disconnected");
        });
        video.srcObject = stream;
      }
      if (s === "clip") {
        playback.setClip(f);
        clipURL = URL.createObjectURL(f);
        video.src = clipURL;
        video.loop = true;
      }
      if (s === "device" || s === "clip") await video.play();
      if (version === sourceVersion)
        log("Camera source changed to " + $("feed").textContent.toLowerCase());
    } catch (error) {
      if (version !== sourceVersion) return;
      if (s === "clip") {
        if (error.name === "AbortError" && video.paused) return;
        videoStatus.textContent = "Unable to play this video. Choose another file.";
        videoStatus.hidden = false;
        return;
      }
      restoreSimulation("Camera unavailable. Check permission or choose a video file.", "Camera unavailable");
    }
  }
  $("source").onchange = (e) => {
    if (e.target.value === "clip") {
      $("source").value = source;
      videoInput.click();
    } else changeSource(e.target.value);
  };
  function playClip(index) {
    if (!clips[index]) return;
    videoList.selectedIndex = index;
    videoList.title = clips[index].name;
    $("previousVideo").disabled = index === 0;
    $("nextVideo").disabled = index === clips.length - 1;
    void changeSource("clip", clips[index]);
  }
  $("previousVideo").onclick = () => playClip(videoList.selectedIndex - 1);
  $("nextVideo").onclick = () => playClip(videoList.selectedIndex + 1);
  videoList.onchange = () => playClip(videoList.selectedIndex);
  $("openVideos").onclick = () => videoInput.click();
  videoInput.onchange = () => {
    if (!videoInput.files.length) return;
    clips = Array.from(videoInput.files);
    videoInput.value = "";
    videoList.replaceChildren(...clips.map((file, i) =>
      new Option(`${i + 1} of ${clips.length} · ${file.name}`, String(i))));
    playClip(0);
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
    if (event.key === "Escape" && expandedInPage && !event.defaultPrevented) {
      expandedInPage = false;
      syncFullscreen();
      return;
    }
    if (
      event.key.toLowerCase() !== "f" || event.defaultPrevented || event.repeat ||
      event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
      event.target?.isContentEditable || event.target?.closest?.("input, textarea, select") ||
      (fullscreenTelemetry.hidden && location.hash === "#controller")
    ) return;
    event.preventDefault();
    void toggleFullscreen();
  });
  expand.onclick = toggleFullscreen;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && source !== "images") resetVideoTracking();
    syncVideoFrameCallback();
  });
  function resetVideoTracking() {
    if (source === "device" || source === "clip") {
      resetTracking(source === "clip");
      depth.resetVideo();
    }
  }
  video.addEventListener("seeking", resetVideoTracking);
  video.addEventListener("resize", resetVideoTracking);
  setInterval(() => {
    if (source === "demo" || document.hidden) return;
    const now = trackingClock.now();
    const frame = getFrame();
    if (source === "images") {
      if (frame && yoloEnabled) void carTracking.sample(getFrame, now, true);
      return;
    }
    const frameDriven = usesVideoFrames();
    if (frame && frame.key !== lastFrameTime) {
      if (!frameDriven && lastFrameTime !== null && frame.key < lastFrameTime) resetVideoTracking();
      lastFrameTime = frame.key;
      if (tagEnabled()) updateTag(frame, performance.now());
      if (yoloEnabled) {
        if (frameDriven) carTracking.expire(now);
        else void carTracking.sample(getFrame, now);
      }
    } else {
      if (tagEnabled() && !video.paused) detected = tagTelemetry.refresh(performance.now());
      if (yoloEnabled) carTracking.expire(now);
    }
    // A seek can finish while the previous detector request is being canceled.
    // A paused video may never deliver another video frame callback.
    if (source === "clip" && video.paused && frame && yoloEnabled && carStatus.dataset.state === "waiting") {
      void carTracking.sample(getFrame, now);
    }
    floor.refresh();
    renderTrackingStatus();
    draw();
  }, 150);
}

export function drawCameraOverlays(ctx, width, height) {
  const frame = getFrame();
  if (!frame) return;
  floor?.draw(ctx, frameFit(frame, width, height));
  if (carTracking) {
    const { observation, wheels, heading } = carTracking.overlay;
    roverMask.draw(ctx, frame, width, height, observation.box, false, carTracking.position);
    drawRoverTrack(ctx, observation, tagTelemetry.roverGeometry, frame, width, height, wheels, heading, carTracking.profileName);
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
