import { $ } from "../../shared/dom.js";
import { cameraIntrinsics, estimateTagPosition, parseCalibration } from "./tag-pose.js";

const degrees = (radians) => radians * 180 / Math.PI;
const angle = (radians) => Number(degrees(radians).toFixed(1)).toFixed(1) + "°";

export function bindTagTelemetry() {
  const panel = $("aprilTagTelemetry");
  const setup = $("tagCalibration");
  const note = $("tagCalibrationStatus");
  const fields = new Map(
    [...panel.querySelectorAll("[data-tag-field]")].map((el) => [el.dataset.tagField, el]),
  );
  let source = "demo";
  let settings = null;
  let latest = null;
  let position = null;
  let lastSeen = null;

  setup.onsubmit = (event) => {
    event.preventDefault();
    const values = new FormData(setup);
    try {
      const calibration = parseCalibration(values.get("intrinsics"));
      const roverSide = Number(values.get("roverSide"));
      if (!Number.isFinite(roverSide) || roverSide <= 0) {
        throw new Error("Enter a positive rover tag size.");
      }
      settings = { calibration, roverSide };
      note.textContent = "Calibration applied to this feed.";
    } catch (error) {
      settings = null;
      note.textContent = error instanceof SyntaxError ? "Enter a valid JSON calibration profile." : error.message;
    }
    position = null;
    render(performance.now());
  };

  function render(now) {
    const bearing = position && [
      Math.atan2(position[0], position[2]),
      Math.atan2(-position[1], Math.hypot(position[0], position[2])),
    ].map(angle).join(" / ");
    const values = {
      status: source === "demo" ? "Choose a camera or video" : latest ? "Tracking rover" : "Searching for rover tag",
      image: latest && [latest.center.x, latest.center.y].map((n) => Math.round(n * 100) + "%").join(" / "),
      age: lastSeen == null ? null : (Math.max(0, now - lastSeen) / 1000).toFixed(1) + " s",
      range: position && Math.hypot(...position).toFixed(2) + " m",
      bearing,
    };
    for (const [key, el] of fields) {
      const value = values[key] ?? "—";
      if (el.textContent !== value) el.textContent = value;
    }
  }

  return {
    changeSource(next) {
      source = next;
      settings = latest = position = lastSeen = null;
      setup.querySelector("fieldset").disabled = next === "demo";
      note.textContent = next === "demo" ? "Select a camera or video to calibrate." : "Apply calibration for this feed to enable range and bearing.";
      render(performance.now());
    },
    update(tag, video, now) {
      latest = tag;
      if (tag) lastSeen = now;
      const camera = cameraIntrinsics(settings?.calibration, video.videoWidth, video.videoHeight);
      if (settings) {
        const message = !video.videoWidth ? "Waiting for video."
          : camera ? "Calibration active for this feed."
          : "Calibration aspect ratio differs from the video.";
        if (note.textContent !== message) note.textContent = message;
      }
      position = estimateTagPosition(tag, settings?.roverSide, camera);
      render(now);
    },
    refresh(now) {
      if (lastSeen != null && now - lastSeen > 1000) latest = position = null;
      render(now);
      return latest;
    },
  };
}
