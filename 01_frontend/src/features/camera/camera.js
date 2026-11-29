import { $ } from "../../shared/dom.js";
import { log } from "../session/activity.js";
import { detectRover } from "./tracker.js";
export let source = "demo";
export let detected = null;
const screen = $("screen");
export const video = $("video");
let stream = null,
  clipURL = "",
  sourceVersion = 0;

export function bindCamera(onSourceChange, draw) {
  function release() {
    detected = null;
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
    $("markerLink").hidden = s === "demo";
    $("source").value = s;
    screen.classList.toggle("live", s !== "demo");
    $("feed").textContent = {
      demo: "SIM FEED",
      device: "DEVICE CAMERA",
      clip: "VIDEO REPLAY",
    }[s];
    $("orientation").hidden = s !== "demo";
    $("frameLabel").textContent =
      s === "demo" ? "SCOUT CAM / OVERHEAD" : "CAMERA / MANUAL OVERLAY";
    onSourceChange();
  }
  async function changeSource(s, f) {
    const version = ++sourceVersion;
    showSource(s);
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
      if (s !== "demo") await video.play();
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
  $("expand").onclick = async () => {
    const viewer = screen.parentElement;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await viewer.requestFullscreen();
    } catch {
      $("hint").textContent = "Fullscreen is unavailable in this browser.";
    }
  };
  setInterval(() => {
    if (source === "demo" || document.hidden) return;
    detected = detectRover(video);
    renderTrackingStatus();
    draw();
  }, 150);
}

export function renderTrackingStatus(roverOnline) {
  const label = $("trackLabel");
  const [state, message] = source === "demo"
    ? roverOnline ? ["simulated", "Simulated rover"] : ["offline", "Rover link offline"]
    : detected ? ["tracked", "Rover tag tracked"] : ["searching", "Tracking lost · show rover tag"];
  label.parentElement.dataset.state = state;
  if (label.textContent !== message) label.textContent = message;
}
