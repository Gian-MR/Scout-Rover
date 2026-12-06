import { $ } from "../../shared/dom.js";
import {
  cameraIntrinsics,
  estimateTagPose,
  estimateTagPosition,
  parseCalibration,
  projectRoverFootprint,
} from "../../../../vision/apriltag/tag-pose.js";
import { getTagHeading } from "../../../../vision/apriltag/detect-tag.js";

const iphone18ProIntrinsics = '{"width":3840,"height":2880,"fx":2740,"fy":2740,"cx":1920,"cy":1440,"distortion":[0,0,0,0,0]}';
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
  let rover = null;
  let roverGeometry = null;
  let activeVideo = null;

  function setCalibrationStatus(state, message) {
    if (note.dataset.state !== state) note.dataset.state = state;
    if (note.textContent !== message) note.textContent = message;
  }

  function calibrationForVideo(video) {
    if (!settings) return null;
    const { videoWidth, videoHeight } = video;
    const camera = cameraIntrinsics(settings.calibration, videoWidth, videoHeight);
    if (camera) setCalibrationStatus("active", "Calibration active for this feed.");
    else if (!videoWidth || !videoHeight) setCalibrationStatus("waiting", "Waiting for video.");
    else setCalibrationStatus("error", "Calibration aspect ratio differs from the video.");
    return camera;
  }

  function updateRoverGeometry() {
    roverGeometry = null;
    if (!rover?.tag || !activeVideo) return;
    const heading = getTagHeading(rover.tag);
    let outline = null;
    if (settings?.footprint) {
      const camera = cameraIntrinsics(settings.calibration, activeVideo.videoWidth, activeVideo.videoHeight);
      const pose = estimateTagPose(rover.tag, settings.roverSide, camera);
      outline = projectRoverFootprint(pose, camera, settings.footprint);
    }
    roverGeometry = { heading, outline };
  }

  $("applyIPhoneCalibration").onclick = () => {
    setup.elements.namedItem("intrinsics").value = iphone18ProIntrinsics;
    setup.requestSubmit();
  };

  setup.onsubmit = (event) => {
    event.preventDefault();
    const values = new FormData(setup);
    try {
      const calibration = parseCalibration(values.get("intrinsics"));
      const roverSide = Number(values.get("roverSide"));
      if (!Number.isFinite(roverSide) || roverSide <= 0) {
        throw new Error("Enter a positive rover tag size.");
      }
      const measurements = ["roverWidth", "roverFront", "roverRear"].map((name) => values.get(name));
      const [width, front, rear] = measurements.map(Number);
      const hasFootprint = measurements.some((value) => value !== "");
      if (hasFootprint && ![width, front, rear].every((value) => Number.isFinite(value) && value > 0)) {
        throw new Error("Enter a positive width, front distance, and rear distance, or leave all three blank.");
      }
      settings = { calibration, roverSide, footprint: hasFootprint ? { width, front, rear } : null };
      calibrationForVideo($("video"));
    } catch (error) {
      settings = null;
      setCalibrationStatus("error", error instanceof SyntaxError ? "Enter a valid JSON calibration profile." : error.message);
    }
    position = null;
    updateRoverGeometry();
    render(performance.now());
  };

  function render(now) {
    const bearing = position && [
      Math.atan2(position[0], position[2]),
      Math.atan2(-position[1], Math.hypot(position[0], position[2])),
    ].map(angle).join(" / ");
    const heading = roverGeometry?.heading;
    const headingDegrees = heading && degrees(Math.atan2(
      (heading.to.x - heading.from.x) * activeVideo.videoWidth,
      (heading.from.y - heading.to.y) * activeVideo.videoHeight,
    ));
    const values = {
      status: source === "demo" ? "Choose a camera or video" : latest ? "Tag 0 visible" : "Searching for rover tag",
      image: latest && [latest.center.x, latest.center.y].map((n) => Math.round(n * 100) + "%").join(" / "),
      age: lastSeen == null ? null : (Math.max(0, now - lastSeen) / 1000).toFixed(1) + " s",
      confidence: Number.isFinite(rover?.box?.confidence) ? Math.round(rover.box.confidence * 100) + "%" : null,
      heading: heading ? ((Math.round(headingDegrees) + 360) % 360) + "°" : null,
      range: position && Math.hypot(...position).toFixed(2) + " m",
      bearing,
      xyz: position && position.map((n) => n.toFixed(2)).join(" / ") + " m",
    };
    for (const [key, el] of fields) {
      const value = values[key] ?? "—";
      if (el.textContent !== value) el.textContent = value;
    }
  }

  function resetObservation(now) {
    latest = position = lastSeen = null;
    rover = roverGeometry = activeVideo = null;
    render(now);
  }

  return {
    resetObservation,
    get roverGeometry() {
      return roverGeometry;
    },
    setRover(observation, video, now) {
      rover = observation;
      activeVideo = video;
      updateRoverGeometry();
      render(now);
    },
    changeSource(next) {
      source = next;
      settings = null;
      setup.querySelector("fieldset").disabled = next === "demo";
      setCalibrationStatus("waiting", next === "demo" ? "Select a camera or video to calibrate." : "Apply calibration for camera-relative measurements.");
      resetObservation(performance.now());
    },
    update(tag, video, now) {
      latest = tag;
      if (tag) lastSeen = now;
      const camera = calibrationForVideo(video);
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
