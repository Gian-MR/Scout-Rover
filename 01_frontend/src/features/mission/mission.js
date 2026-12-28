import { equal } from "../../../../simulation/plan-route.js";
import { COURSE, COLUMNS as cols, ROWS as rows, HOME, courseViewport, drawCourse, drawVehicle, obstacleInMeters, toMeters } from "../../../../simulation/course-view.js";
import { STEP_SECONDS } from "../../../../simulation/environment.js";
import { canOccupy, overlapsObstacle } from "../../../../simulation/geometry.js";
import { degrees, driveTargets } from "../../../../simulation/vehicle.js";
import { simulateMission, createPlayback } from "../../../../simulation/mission.js";
import { bindVehicleSettings } from "./vehicle-settings.js";
import { createRoverTelemetry } from "./rover-telemetry.js";
import { $, icon, icons } from "../../shared/dom.js";
import { log } from "../session/activity.js";
import { vehicles, bindFleet } from "../fleet/fleet.js";
import { bindCamera, drawCameraOverlays, renderTrackingStatus, imageViewport, selectCameraRover, source } from "../camera/camera.js";
let rover = { ...HOME },
  target = null,
  route = [],
  barriers = [],
  tool = "goal",
  status = "Standby",
  keyboardPoint = null;
let hoverPoint = null;
let obstacleDrag = null;
let keyboardAnchor = null;
let running = false;
let waypoints = [], reached = 0, legOffset = 0;
let preview = null, playback = null;
let command = { speed: 0, steering: 0 };
const vehicleSettings = bindVehicleSettings(applyVehicle);
let vehicle = vehicleSettings.vehicle;
const courseTerrain = new Image();
courseTerrain.onload = draw;
courseTerrain.src = "/assets/course.webp";
const canvas = $("overlay");
const screen = $("screen");
const imageAnnotations = new Map();
let annotatedImage = null;

function annotationViewport(width, height) {
  return source === "images" ? imageViewport(width, height) : courseViewport(width, height, source === "demo");
}
function barrierBetween(start, end) {
  return {
    left: Math.min(start.x, end.x),
    top: Math.min(start.y, end.y),
    right: Math.max(start.x, end.x),
    bottom: Math.max(start.y, end.y),
  };
}
const contains = (barrier, x, y) =>
  x >= barrier.left && x <= barrier.right && y >= barrier.top && y <= barrier.bottom;
const blocked = (x, y) => barriers.some((barrier) => contains(barrier, x, y));
function canPlaceBarrier(barrier) {
  const pending = source === "demo" ? waypoints.slice(reached) : target ? [target] : [];
  if (pending.some((p) => contains(barrier, p.x, p.y))) return false;
  return source !== "demo" || !overlapsObstacle(rover, vehicle, obstacleInMeters(barrier));
}
function scenario() {
  const { x, y, heading } = rover;
  const goals = waypoints.slice(reached).map(toMeters);
  return { start: { x, y, heading }, goal: goals[0], goals, obstacles: barriers.map(obstacleInMeters) };
}
function plan() {
  preview = source === "demo" && reached < waypoints.length
    ? simulateMission({ world: COURSE, vehicle, ...scenario() }) : null;
  if (preview?.outcome !== "ready") return [];
  return [rover, ...preview.steps.map((step) => step.observation)];
}
function refreshPlan() {
  route = plan();
  status = source !== "demo" ? "Annotated" : !target ? "Standby" :
    reached === waypoints.length ? "Arrived" : route.length ? "Ready" : "No route";
  selectTool(tool);
  update();
}
function applyVehicle(next) {
  if (!canOccupy(rover, COURSE, next, barriers.map(obstacleInMeters))) {
    throw new Error("This footprint needs more room. Clear the course or remove nearby obstacles.");
  }
  if (running) stop("Paused");
  vehicle = next;
  refreshPlan();
}
function draw() {
  const { width: w, height: h } = screen.getBoundingClientRect(),
    dpr = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(w * dpr), pixelHeight = Math.round(h * dpr);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!w || !h) return;
  const viewport = annotationViewport(w, h);
  if (!viewport) return;
  if (source === "demo") drawCourse(ctx, viewport, courseTerrain);
  else drawCameraOverlays(ctx, w, h);
  const { left, top, width, height } = viewport;
  const pos = (p) => [left + (p.x + 0.5) * width / cols, top + (p.y + 0.5) * height / rows];
  function barrierRect(barrier) {
    return [
      left + barrier.left * width / cols, top + barrier.top * height / rows,
      (barrier.right - barrier.left + 1) * width / cols, (barrier.bottom - barrier.top + 1) * height / rows,
    ];
  }
  ctx.fillStyle = "#ff895e88";
  barriers.forEach((barrier) => ctx.fillRect(...barrierRect(barrier)));
  const corner = obstacleDrag?.end ?? hoverPoint ?? keyboardPoint;
  if (tool === "block" && corner) {
    const preview = barrierBetween(obstacleDrag?.start ?? keyboardAnchor ?? corner, corner);
    const allowed = canPlaceBarrier(preview);
    const rect = barrierRect(preview);
    ctx.save();
    ctx.fillStyle = allowed ? "#ff895e50" : "#ff444455";
    ctx.strokeStyle = allowed ? "#ffe0ca" : "#ff6666";
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 4]);
    ctx.fillRect(...rect);
    ctx.strokeRect(...rect);
    ctx.restore();
  }
  if (source === "demo" && vehicles[1].online) {
    ctx.beginPath();
    route.forEach((p, i) => ctx[i ? "lineTo" : "moveTo"](
      left + p.x * width / COURSE.width,
      top + p.y * height / COURSE.height,
    ));
    ctx.strokeStyle = "#a7ffce";
    ctx.lineWidth = 2;
    ctx.setLineDash([5, 5]);
    ctx.stroke();
    ctx.setLineDash([]);
    drawVehicle(ctx, rover, vehicle, viewport);
  }
  if (waypoints.length > 1) {
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "bold 12px system-ui";
    waypoints.forEach((p, index) => {
      const [x, y] = pos(p);
      ctx.fillStyle = index < reached ? "#a1aeae" : "#a1f5ca";
      ctx.beginPath();
      ctx.arc(x, y, 10, 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillStyle = "#08120e";
      ctx.fillText(String(index + 1), x, y, 17);
    });
    ctx.restore();
  }
  for (const [p, color] of [
    [waypoints.length > 1 ? null : target, "#b1ffd2"],
    [keyboardPoint, "#fff"],
  ]) {
    if (!p) continue;
    const [x, y] = pos(p);
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.fillRect(x - 2, y - 2, 4, 4);
  }
}
function update() {
  $("state").textContent = status;
  const goal = target && (source === "demo" ? toMeters(waypoints[reached] ?? target) : target);
  $("waypoint").hidden = $("undoWaypoint").hidden = source !== "demo";
  $("undoWaypoint").disabled = reached >= waypoints.length;
  const list = $("waypointList");
  list.hidden = !waypoints.length || (waypoints.length === 1 && tool !== "waypoint");
  list.replaceChildren();
  if (!list.hidden) waypoints.forEach((point, index) => {
    const row = document.createElement("li");
    const { x, y } = toMeters(point);
    row.textContent = x.toFixed(2) + " / " + y.toFixed(2) + " m";
    const label = document.createElement("span");
    if (index === reached) row.setAttribute("aria-current", "step");
    label.textContent = index < reached ? "Reached" : index === reached ? "Next" : "";
    row.append(label);
    list.append(row);
  });
  $("coords").textContent = goal
    ? source === "demo" ? `${goal.x.toFixed(2)} / ${goal.y.toFixed(2)} m` : `X ${goal.x} / Y ${goal.y}`
    : "—";
  $("vehicleSetup").hidden = source !== "demo";
  $("exportScenario").hidden = source !== "demo";
  $("exportScenario").disabled = reached >= waypoints.length || running;
  $("run").disabled =
    source !== "demo" ||
    !vehicles.every((v) => v.online) ||
    !target ||
    (!running && (route.length < 2 || status === "Arrived"));
  $("run").innerHTML =
    icon(running ? "circle-stop" : "play") +
    (running ? "Stop simulation" : "Run simulation");
  $("clear").disabled = !target && !barriers.length && !running;
  $("removeBarrier").disabled = barriers.length === 0;
  renderTrackingStatus(vehicles[1].online);
  renderHeading();
  icons($("run"));
  draw();
}
function renderHeading() {
  if (vehicles[1].online) {
    const heading = (Math.round(degrees(rover.heading) + 90) + 360) % 360;
    $("rover-3").textContent = String(heading).padStart(3, "0");
  }
}
function stop(reason) {
  running = false;
  playback = null;
  command = { speed: 0, steering: 0 };
  rover = { ...rover, speed: 0, steering: 0 };
  status = reason;
  update();
}
function clearCourse() {
  rover = { ...HOME };
  target = preview = null;
  waypoints = [];
  reached = 0;
  route = [];
  barriers = [];
  keyboardPoint = null;
  stop("Standby");
}
function selectTool(t) {
  cancelObstacleDrag();
  keyboardAnchor = hoverPoint = null;
  tool = t;
  screen.classList.toggle("drawing-obstacle", t === "block");
  screen.setAttribute("aria-label", (source === "demo" ? {
    waypoint: "Course view. Click or use arrows and Enter to append a waypoint.",
    goal: "Course view. Click to place a goal. Use arrow keys and Enter to place with keyboard.",
    block: "Course view. Drag to draw an obstacle. With the keyboard, use arrows to move and Enter to set each corner.",
    remove: "Course view. Click an obstacle to remove it. Use arrow keys and Enter to remove with keyboard.",
  } : {
    goal: "Camera view. Click a detected car to lock or release it, or elsewhere to place a goal. Use arrow keys and Enter to place with keyboard.",
    block: "Camera view. Drag to draw an obstacle. With the keyboard, use arrows to move and Enter to set each corner.",
    remove: "Camera view. Click a detected car to lock or release it, or an obstacle to remove it. Use arrow keys and Enter to remove with keyboard.",
  })[t]);
  $("goal").setAttribute("aria-pressed", t === "goal");
  $("waypoint").setAttribute("aria-pressed", t === "waypoint");
  $("block").setAttribute("aria-pressed", t === "block");
  $("removeBarrier").setAttribute("aria-pressed", t === "remove");
  $("hint").textContent = {
    goal: "Tap the view to place a goal.",
    waypoint: "Tap to add stops in order. Use arrows and Enter on the course.",
    block: "Drag across the view to draw an obstacle.",
    remove: "Tap a barrier to remove it.",
  }[t];
  if (preview?.failedWaypoint) {
    const reason = { unreachable: "no clear path", collision: "the turn leaves clear space", timeout: "cannot finish the turn in time" };
    $("hint").textContent = "Waypoint " + (reached + preview.failedWaypoint) + " · " +
      reason[preview.outcome] + ". Change the course or undo a stop.";
  }
  draw();
}
function place(p, barrier) {
  if (tool === "remove") {
    // Barriers are rendered in insertion order. Remove the topmost hit.
    const index = barriers.findLastIndex(
      (barrier) => contains(barrier, p.x, p.y),
    );
    if (index === -1) {
      $("hint").textContent = "Choose a marked barrier.";
      return;
    }
    if (running) stop("Paused");
    barriers.splice(index, 1);
    if (!barriers.length) {
      selectTool("goal");
      $("goal").focus({ preventScroll: true });
    }
    log("Obstacle removed");
  } else if (tool === "goal" || tool === "waypoint") {
    if (blocked(p.x, p.y)) {
      $("hint").textContent = "Choose a goal outside the obstacle.";
      return;
    }
    if (running) stop("Paused");
    if (source === "demo") {
      if (tool === "goal" || reached === waypoints.length) {
        waypoints = [];
        reached = 0;
      }
      waypoints.push(p);
    }
    target = p;
    log(tool === "waypoint" ? "Waypoint " + waypoints.length + " added" : "Goal placed");
  } else {
    if (!canPlaceBarrier(barrier)) {
      $("hint").textContent = "Keep the rover and goal clear.";
      draw();
      return;
    }
    if (running) stop("Paused");
    barriers.push(barrier);
    log("Obstacle marked");
  }
  refreshPlan();
}
function pointInView(e, constrain = false) {
  const bounds = screen.getBoundingClientRect();
  const view = annotationViewport(bounds.width, bounds.height);
  if (!view?.width || !view.height) return null;
  const x = (e.clientX - bounds.left - view.left) / view.width;
  const y = (e.clientY - bounds.top - view.top) / view.height;
  if (!constrain && (x < 0 || x >= 1 || y < 0 || y >= 1)) return null;
  return {
    x: Math.max(0, Math.min(cols - 1, Math.floor(x * cols))),
    y: Math.max(0, Math.min(rows - 1, Math.floor(y * rows))),
  };
}
function cancelObstacleDrag() {
  if (!obstacleDrag) return;
  const { pointerId } = obstacleDrag;
  obstacleDrag = null;
  if (screen.hasPointerCapture(pointerId)) screen.releasePointerCapture(pointerId);
}
screen.onclick = (event) => {
  const point = pointInView(event);
  if (tool !== "block" && !selectCameraRover(event) && point) place(point);
};
screen.onpointerdown = (event) => {
  if (tool !== "block" || event.button !== 0 || obstacleDrag) return;
  const point = pointInView(event);
  if (!point) return;
  keyboardAnchor = keyboardPoint = hoverPoint = null;
  obstacleDrag = { pointerId: event.pointerId, start: point, end: point };
  screen.setPointerCapture(event.pointerId);
  draw();
};
screen.onpointermove = (event) => {
  if (obstacleDrag) {
    if (obstacleDrag.pointerId !== event.pointerId) return;
    const point = pointInView(event, true);
    if (!point || equal(point, obstacleDrag.end)) return;
    obstacleDrag.end = point;
    draw();
    return;
  }
  if (keyboardAnchor) return;
  if (tool !== "block" || event.pointerType === "touch") return;
  const point = pointInView(event);
  if (!point && !hoverPoint || point && hoverPoint && equal(point, hoverPoint)) return;
  hoverPoint = point;
  draw();
};
screen.onpointerup = (event) => {
  if (obstacleDrag?.pointerId !== event.pointerId) return;
  const barrier = barrierBetween(obstacleDrag.start, pointInView(event, true) ?? obstacleDrag.end);
  cancelObstacleDrag();
  place(null, barrier);
};
screen.onpointercancel = screen.onlostpointercapture = (event) => {
  if (obstacleDrag?.pointerId !== event.pointerId) return;
  cancelObstacleDrag();
  draw();
};
screen.onpointerleave = () => {
  if (!hoverPoint) return;
  hoverPoint = null;
  draw();
};
screen.onkeydown = (e) => {
  if (source === "images" && !imageViewport(1, 1)) return;
  if (e.key === "Escape" && (obstacleDrag || keyboardAnchor)) {
    e.preventDefault();
    cancelObstacleDrag();
    keyboardAnchor = null;
    draw();
    return;
  }
  const dirs = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  if (!dirs[e.key] && !["Enter", " "].includes(e.key)) return;
  e.preventDefault();
  if (obstacleDrag || (e.repeat && !dirs[e.key])) return;
  hoverPoint = null;
  keyboardPoint ??= { x: 20, y: 12 };
  if (dirs[e.key]) {
    const [x, y] = dirs[e.key];
    keyboardPoint = {
      x: Math.max(0, Math.min(cols - 1, keyboardPoint.x + x)),
      y: Math.max(0, Math.min(rows - 1, keyboardPoint.y + y)),
    };
    draw();
  } else if (tool !== "block") {
    place({ ...keyboardPoint });
  } else if (keyboardAnchor) {
    const barrier = barrierBetween(keyboardAnchor, keyboardPoint);
    keyboardAnchor = null;
    place(null, barrier);
  } else {
    keyboardAnchor = keyboardPoint;
    draw();
  }
};
screen.onblur = () => {
  keyboardAnchor = keyboardPoint = null;
  draw();
};
$("goal").onclick = () => selectTool("goal");
$("waypoint").onclick = () => selectTool("waypoint");
$("undoWaypoint").onclick = () => {
  if (running) stop("Paused");
  waypoints.pop();
  target = waypoints.at(-1) ?? null;
  refreshPlan();
  log("Last waypoint removed");
};
$("block").onclick = () => selectTool("block");
$("removeBarrier").onclick = () => selectTool("remove");
$("clear").onclick = () => {
  clearCourse();
  selectTool("goal");
  log("Course cleared");
};
$("exportScenario").onclick = () => {
  const config = { world: COURSE, vehicle, ...scenario() };
  const file = new Blob([JSON.stringify(config, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = "rover-scenario.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
$("run").onclick = () => {
  if (running) {
    route = plan();
    stop("Paused");
    log("Simulation stopped");
    return;
  }
  route = plan();
  if (route.length < 2) {
    stop("No route");
    return;
  }
  playback = createPlayback(preview);
  legOffset = reached;
  running = true;
  status = "Running";
  log("Simulation started");
  update();
};
setInterval(() => {
  if (!running) return;
  const result = playback.step();
  command = driveTargets(result.action, vehicle);
  rover = result.observation;
  if (result.arrived) {
    reached = legOffset + result.waypoint;
    if (result.state === "arrived") {
      stop("Arrived");
      log("Rover reached goal");
      return;
    }
    log("Reached waypoint " + reached);
    update();
  }
  renderHeading();
  draw();
}, STEP_SECONDS * 1000);

bindFleet(() => {
  if (!running) return;
  route = plan();
  stop("Paused");
}, update);
bindCamera(() => {
  imageAnnotations.clear();
  annotatedImage = null;
  clearCourse();
  selectTool("goal");
}, draw, (file, replacing) => {
  if (replacing) imageAnnotations.clear();
  else if (annotatedImage) imageAnnotations.set(annotatedImage, { target, barriers });
  annotatedImage = file;
  const saved = imageAnnotations.get(file);
  cancelObstacleDrag();
  hoverPoint = keyboardAnchor = keyboardPoint = null;
  target = saved?.target ?? null;
  barriers = saved?.barriers ?? [];
  status = target || barriers.length ? "Annotated" : "Standby";
  if (tool === "remove" && !barriers.length) selectTool("goal");
  update();
});
new ResizeObserver(draw).observe(screen);
update();
log("Simulation ready · both vehicle links connected");

export const roverTelemetry = createRoverTelemetry(() => ({
  online: vehicles[1].online,
  command: { speed: command.speed, steering: degrees(command.steering) },
  feedback: { speed: rover.speed, steering: Math.round(degrees(rover.steering)) },
}));
export const simulationVehicle = () => vehicle;
