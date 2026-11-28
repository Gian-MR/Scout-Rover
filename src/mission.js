import { $, icon, icons } from "./dom.js";
import { log } from "./activity.js";
import { vehicles, bindFleet } from "./fleet.js";
import { bindCamera, source, detected, video } from "./camera.js";
import { drawTag } from "../tracker.js";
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
export let running = false;
export let steeringCommand = 0;
const canvas = $("overlay");
const screen = $("screen");
const blocked = (x, y) =>
  barriers.some((p) => Math.abs(x - p.x) <= 1 && Math.abs(y - p.y) <= 1);
const equal = (a, b) => a.x === b.x && a.y === b.y;
function plan() {
  if (!target) return [];
  const queue = [rover],
    previous = new Map([[rover.y * cols + rover.x, null]]);
  for (let n = 0; n < queue.length; n++) {
    const here = queue[n];
    if (equal(here, target)) {
      const result = [];
      let p = here;
      while (p) {
        result.push(p);
        p = previous.get(p.y * cols + p.x);
      }
      return result.reverse();
    }
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
    ]) {
      const x = here.x + dx,
        y = here.y + dy,
        key = y * cols + x;
      if (
        x < 0 ||
        x >= cols ||
        y < 0 ||
        y >= rows ||
        previous.has(key) ||
        blocked(x, y) ||
        blocked(x, here.y) ||
        blocked(here.x, y)
      )
        continue;
      previous.set(key, here);
      queue.push({ x, y });
    }
  }
  return [];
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
  barriers.forEach((p) => {
    const [x, y] = pos(p);
    ctx.fillStyle = "#ff895e88";
    ctx.fillRect(
      x - (1.5 * w) / cols,
      y - (1.5 * h) / rows,
      (3 * w) / cols,
      (3 * h) / rows,
    );
  });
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
  $("trackLabel").textContent =
    source === "demo"
      ? vehicles[1].online
        ? "Simulated rover"
        : "Rover link offline"
      : detected
        ? "Rover tag tracked"
        : "Tracking lost · show rover tag";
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
  $("hint").textContent =
    t === "goal"
      ? "Tap the view to place a goal."
      : "Tap the view to mark a blocked area.";
}
function place(p) {
  if (running) stop("Paused");
  if (tool === "goal") {
    if (blocked(p.x, p.y)) {
      $("hint").textContent = "Choose a goal outside the obstacle.";
      return;
    }
    target = p;
    log("Goal placed");
  } else {
    if (
      [rover, target]
        .filter(Boolean)
        .some((a) => Math.abs(a.x - p.x) <= 1 && Math.abs(a.y - p.y) <= 1)
    ) {
      $("hint").textContent = "Keep the rover and goal clear.";
      return;
    }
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
screen.onclick = (e) => {
  const r = screen.getBoundingClientRect();
  place({
    x: Math.min(cols - 1, Math.floor(((e.clientX - r.left) * cols) / r.width)),
    y: Math.min(rows - 1, Math.floor(((e.clientY - r.top) * rows) / r.height)),
  });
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
