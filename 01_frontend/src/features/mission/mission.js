import { equal, planRoute } from "./plan-route.js";
import { createRoverTelemetry } from "./rover-telemetry.js";
import { $, icon, icons } from "../../shared/dom.js";
import { log } from "../session/activity.js";
import { vehicles, bindFleet } from "../fleet/fleet.js";
import { bindCamera, renderTrackingStatus, source, detected, video } from "../camera/camera.js";
import { drawTag } from "../camera/tracker.js";
const cols = 40,
  rows = 24;
const home = { x: 11, y: 15 };
let rover = { ...home },
  target = null,
  route = [],
  barriers = [],
  tool = "goal",
  status = "Standby",
  keyboardPoint = null,
  heading = 32;
let hoverPoint = null;
let running = false;
let steeringCommand = 0;
const canvas = $("overlay");
const screen = $("screen");
const blocked = (x, y) =>
  barriers.some((p) => Math.abs(x - p.x) <= 1 && Math.abs(y - p.y) <= 1);
function canPlaceBarrier(point) {
  return ![rover, target].some(
    (item) => item && Math.abs(item.x - point.x) <= 1 && Math.abs(item.y - point.y) <= 1,
  );
}
function plan() {
  return planRoute({ rover, target, cols, rows, blocked });
}
function draw() {
  const { width: w, height: h } = screen.getBoundingClientRect(),
    dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  if (source !== "demo") drawTag(ctx, detected, video, w, h);
  const pos = (p) => [((p.x + 0.5) * w) / cols, ((p.y + 0.5) * h) / rows];
  function barrierRect(point) {
    const [x, y] = pos(point);
    return [x - (1.5 * w) / cols, y - (1.5 * h) / rows, (3 * w) / cols, (3 * h) / rows];
  }
  ctx.fillStyle = "#ff895e88";
  barriers.forEach((point) => ctx.fillRect(...barrierRect(point)));
  const preview = hoverPoint ?? keyboardPoint;
  if (tool === "block" && preview) {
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
    route.forEach((p, i) => ctx[i ? "lineTo" : "moveTo"](...pos(p)));
    ctx.strokeStyle = "#a7ffce";
    ctx.lineWidth = 3;
    ctx.setLineDash([5, 5]);
    ctx.stroke();
    ctx.setLineDash([]);
    const [x, y] = pos(rover);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((heading * Math.PI) / 180);
    ctx.fillStyle = "#a6ffce";
    ctx.strokeStyle = "#10291e";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(8, 9);
    ctx.lineTo(0, 5);
    ctx.lineTo(-8, 9);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = "#0a1d16";
    ctx.fillRect(x + 13, y - 9, 46, 18);
    ctx.fillStyle = "#b7ffd6";
    ctx.font = "11px monospace";
    ctx.fillText("ROVER", x + 19, y + 4);
  }
  for (const [p, color] of [
    [target, "#b1ffd2"],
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
  $("coords").textContent = target ? `X ${target.x} / Y ${target.y}` : "—";
  $("run").disabled =
    source !== "demo" ||
    !vehicles.every((v) => v.online) ||
    !target ||
    route.length < 2;
  $("run").innerHTML =
    icon(running ? "circle-stop" : "play") +
    (running ? "Stop simulation" : "Run simulation");
  $("clear").disabled = !target && !barriers.length && !running;
  $("removeBarrier").disabled = barriers.length === 0;
  renderTrackingStatus(vehicles[1].online);
  if (!running) steeringCommand = 0;
  if (vehicles[1].online) $("rover-3").textContent = String(Math.round(heading)).padStart(3, "0");
  icons($("run"));
  draw();
}
function stop(reason) {
  running = false;
  status = reason;
  update();
}
function clearCourse() {
  rover = { ...home };
  heading = 32;
  target = null;
  route = [];
  barriers = [];
  keyboardPoint = null;
  stop("Standby");
}
function selectTool(t) {
  tool = t;
  $("goal").setAttribute("aria-pressed", t === "goal");
  $("block").setAttribute("aria-pressed", t === "block");
  $("removeBarrier").setAttribute("aria-pressed", t === "remove");
  $("hint").textContent = {
    goal: "Tap the view to place a goal.",
    block: "Tap the view to mark a blocked area.",
    remove: "Tap a barrier to remove it.",
  }[t];
  draw();
}
function place(p) {
  if (tool === "remove") {
    // Barriers are rendered in insertion order. Remove the topmost hit.
    const index = barriers.findLastIndex(
      (barrier) => Math.abs(barrier.x - p.x) <= 1 && Math.abs(barrier.y - p.y) <= 1,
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
  } else if (tool === "goal") {
    if (blocked(p.x, p.y)) {
      $("hint").textContent = "Choose a goal outside the obstacle.";
      return;
    }
    if (running) stop("Paused");
    target = p;
    log("Goal placed");
  } else {
    if (!canPlaceBarrier(p)) {
      $("hint").textContent = "Keep the rover and goal clear.";
      return;
    }
    if (running) stop("Paused");
    barriers.push(p);
    log("Obstacle marked");
  }
  route = source === "demo" ? plan() : [];
  status =
    source !== "demo"
      ? "Annotated"
      : target
        ? route.length
          ? "Ready"
          : "No route"
        : "Standby";
  selectTool(tool);
  update();
}
function pointInView(e) {
  const r = screen.getBoundingClientRect();
  return {
    x: Math.min(cols - 1, Math.floor(((e.clientX - r.left) * cols) / r.width)),
    y: Math.min(rows - 1, Math.floor(((e.clientY - r.top) * rows) / r.height)),
  };
}
screen.onclick = (event) => place(pointInView(event));
screen.onpointermove = (event) => {
  if (tool !== "block" || event.pointerType === "touch") return;
  const point = pointInView(event);
  if (point.x === hoverPoint?.x && point.y === hoverPoint?.y) return;
  hoverPoint = point;
  draw();
};
screen.onpointerleave = () => {
  if (!hoverPoint) return;
  hoverPoint = null;
  draw();
};
screen.onkeydown = (e) => {
  const dirs = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  if (!dirs[e.key] && !["Enter", " "].includes(e.key)) return;
  e.preventDefault();
  hoverPoint = null;
  keyboardPoint ??= { x: 20, y: 12 };
  if (dirs[e.key]) {
    const [x, y] = dirs[e.key];
    keyboardPoint = {
      x: Math.max(0, Math.min(cols - 1, keyboardPoint.x + x)),
      y: Math.max(0, Math.min(rows - 1, keyboardPoint.y + y)),
    };
    draw();
  } else place({ ...keyboardPoint });
};
screen.onblur = () => {
  keyboardPoint = null;
  draw();
};
$("goal").onclick = () => selectTool("goal");
$("block").onclick = () => selectTool("block");
$("removeBarrier").onclick = () => selectTool("remove");
$("clear").onclick = () => {
  clearCourse();
  selectTool("goal");
  log("Course cleared");
};
$("run").onclick = () => {
  if (running) {
    stop("Paused");
    log("Simulation stopped");
    return;
  }
  running = true;
  status = "Running";
  log("Simulation started");
  update();
};
setInterval(() => {
  if (!running) return;
  const next = route[1];
  const angle =
    ((Math.atan2(next.x - rover.x, rover.y - next.y) * 180) / Math.PI + 360) %
    360;
  steeringCommand = Math.max(-30, Math.min(30, ((angle - heading + 540) % 360) - 180));
  heading = angle;
  rover = next;
  route.shift();
  if (route.length < 2) {
    stop("Arrived");
    log("Rover reached goal");
  } else update();
}, 180);

bindFleet(() => { if (running) stop("Paused"); }, update);
bindCamera(() => { clearCourse(); selectTool("goal"); }, draw);
new ResizeObserver(draw).observe(screen);
update();
log("Simulation ready · both vehicle links connected");

export const roverTelemetry = createRoverTelemetry(() => ({
  online: vehicles[1].online,
  speed: running ? 0.8 : 0,
  steering: steeringCommand,
}));
