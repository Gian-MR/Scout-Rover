import { containsPoint } from "../../../../vision/rover-tracking/rover-association.js";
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
  let enabled = false;
  let settings = null;
  let latest = null;
  let position = null;
  let lastSeen = null;
  let rover = null;
  let roverGeometry = null;
  let activeFrame = null;

  function setCalibrationStatus(state, message) {
    if (note.dataset.state !== state) note.dataset.state = state;
    if (note.textContent !== message) note.textContent = message;
  }

  function calibrationForFrame(frame) {
    if (!settings) return null;
    const { width, height } = frame ?? {};
    const camera = cameraIntrinsics(settings.calibration, width, height);
    if (camera) setCalibrationStatus("active", "Calibration active for this feed.");
    else if (!width || !height) setCalibrationStatus("waiting", "Waiting for a frame.");
    else setCalibrationStatus("error", "Calibration aspect ratio differs from this frame.");
    return camera;
  }

  function updateRoverGeometry() {
    roverGeometry = null;
    if (!latest || !rover?.box || !activeFrame) return;
    const matches = (box) => containsPoint(box, latest.center) &&
      latest.corners.every((corner) => containsPoint(box, corner, 0.08));
    if (!matches(rover.box) || rover.candidates.some(matches)) return;
    const heading = getTagHeading(latest);
    let outline = null;
    if (settings?.footprint) {
      const camera = cameraIntrinsics(settings.calibration, activeFrame.width, activeFrame.height);
      const pose = estimateTagPose(latest, settings.roverSide, camera);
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
      const camera = calibrationForFrame(activeFrame);
      position = estimateTagPosition(latest, roverSide, camera);
    } catch (error) {
      settings = null;
      position = null;
      setCalibrationStatus("error", error instanceof SyntaxError ? "Enter a valid JSON calibration profile." : error.message);
    }
    updateRoverGeometry();
    render(performance.now());
  };

  function render(now) {
    const bearing = position && [
      Math.atan2(position[0], position[2]),
      Math.atan2(-position[1], Math.hypot(position[0], position[2])),
    ].map(angle).join(" / ");
    const heading = activeFrame && getTagHeading(latest);
    const headingDegrees = heading && degrees(Math.atan2(
      (heading.to.x - heading.from.x) * activeFrame.width,
      (heading.from.y - heading.to.y) * activeFrame.height,
    ));
    const values = {
      status: !enabled ? "Off" : source === "demo" ? "Choose a camera source" : latest ? "Tag 0 visible" : "Searching for tag 0",
      image: latest && [latest.center.x, latest.center.y].map((n) => Math.round(n * 100) + "%").join(" / "),
      age: source === "images" || lastSeen == null ? null : (Math.max(0, now - lastSeen) / 1000).toFixed(1) + " s",
      confidence: enabled && Number.isFinite(rover?.box?.confidence) ? Math.round(rover.box.confidence * 100) + "%" : null,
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
    rover = roverGeometry = activeFrame = null;
    render(now);
  }

  return {
    resetObservation,
    setEnabled(next, now) {
      enabled = next;
      latest = position = lastSeen = null;
      updateRoverGeometry();
      render(now);
    },
    get roverGeometry() {
      return roverGeometry;
    },
    setRover(observation, frame, now) {
      rover = observation;
      activeFrame = frame;
      updateRoverGeometry();
      render(now);
    },
    changeSource(next) {
      source = next;
      settings = null;
      setup.querySelector("fieldset").disabled = next === "demo";
      setCalibrationStatus("waiting", next === "demo" ? "Select a camera source to calibrate." : "Apply calibration for camera-relative measurements.");
      resetObservation(performance.now());
    },
    update(tag, frame, now) {
      activeFrame = frame;
      latest = tag;
      if (tag) lastSeen = now;
      const camera = calibrationForFrame(frame);
      position = estimateTagPosition(tag, settings?.roverSide, camera);
      updateRoverGeometry();
      render(now);
    },
    refresh(now) {
      if (latest && now - lastSeen > 1000) {
        latest = position = null;
        updateRoverGeometry();
      }
      render(now);
      return latest;
    },
  };
}
