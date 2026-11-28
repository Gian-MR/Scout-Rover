import "@fontsource-variable/geist";
import "@fontsource/ibm-plex-mono/400.css";
import "./style.css";
import { detectRover, drawTag } from "./tracker.js";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

const $ = (id) => document.getElementById(id);
const icon = (name) => '<i aria-hidden="true" data-icon="' + name + '"></i>';
function icons(root = document) {
  root
    .querySelectorAll("[data-icon]")
    .forEach((el) =>
      el.style.setProperty("--icon", "url(/icons/" + el.dataset.icon + ".svg)"),
    );
}
const vehicles = [
  {
    id: "scout",
    role: "Aerial vehicle",
    name: "DJI Mavic 2",
    icon: "drone",
    online: true,
    metrics: [
      ["Speed", "0.0", "m/s", "gauge"],
      ["Altitude", "12.4", "m", "move-up-right"],
      ["Battery", "86", "%", "battery"],
      ["Heading", "048", "°", "compass"],
    ],
  },
  {
    id: "rover",
    role: "Ground vehicle",
    name: "Losi 8IGHT-T 2.0",
    icon: "truck",
    online: true,
    metrics: [
      ["Speed", "0.0", "m/s", "gauge"],
      ["Steering", "0", "°", "navigation"],
      ["Battery", "92", "%", "battery"],
      ["Heading", "032", "°", "compass"],
    ],
  },
];
let steeringCommand = 0;
let feedbackSpeed = 0;
let feedbackAngle = 0;
const start = performance.now();
function duration(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, "0")).join(":");
}
const clock = () => duration(performance.now() - start);
let testStarted = null;
let testElapsed = 0;
function updateTimers() {
  $("time").textContent = clock();
  $("testTime").textContent = duration(testElapsed + (testStarted === null ? 0 : performance.now() - testStarted));
}
$("timerToggle").onclick = () => {
  if (testStarted === null) {
    testStarted = performance.now();
    $("timerToggle").textContent = "Pause timer";
  } else {
    testElapsed += performance.now() - testStarted;
    testStarted = null;
    $("timerToggle").textContent = "Resume timer";
  }
  $("timerReset").disabled = false;
  updateTimers();
};
$("timerReset").onclick = () => {
  testElapsed = 0;
  testStarted = null;
  $("timerToggle").textContent = "Start timer";
  $("timerReset").disabled = true;
  updateTimers();
};
$("moreEvents").onclick = () => {
  const expanded = $("events").classList.toggle("expanded");
  $("moreEvents").setAttribute("aria-expanded", String(expanded));
  $("moreEvents").textContent = expanded ? "Show latest 10" : "View all activity";
};
function log(text) {
  const item = document.createElement("li");
  const time = document.createElement("span");
  time.className = "logtime";
  time.textContent = clock();
  item.append(time, text);
  $("events").prepend(item);
  $("moreEvents").hidden = $("events").children.length <= 10;
  $("eventCount").textContent =
    $("events").children.length +
    ($("events").children.length === 1 ? " event" : " events");
}
setInterval(updateTimers, 250);
const historyRanges = {Speed:[0,1], Altitude:[0,20], Steering:[-30,30], Battery:[0,100], Heading:[0,360]};
function scaleLabels(min, max, unit) {
  return `<div class="scale-labels"><span>${max}${unit}</span><span>${min}${unit}</span></div>`;
}
function renderFleet() {
  $("fleet").innerHTML = vehicles
    .map(
      (
        v,
      ) => `<article class="vehicle ${v.online ? "" : "off"}"><div class="portrait">
    <button class="vehicle-image" data-vehicle="${v.id}" aria-pressed="${v.online}" aria-label="Toggle simulated ${v.name} connection" title="${v.online ? 'Connected' : 'Disconnected'} · Toggle simulated link"><img src="/assets/${v.id}.webp" alt=""></button>
    <div class="ident"><span class="role">${v.role}</span><h3>${v.name}</h3></div></div><div class="history-list">
      <div class="history-key"><span>Telemetry</span><span>Last 30 seconds</span></div>
      ${v.metrics.map(([label, value, unit, glyph], i) => `<div class="history-row">
        <div><div class="history-label">${icon(glyph)} ${label}</div>
        <strong><span id="${v.id}-${i}">${v.online ? value : "—"}</span><small>${unit}</small></strong></div>
        <div class="scaled-chart">${scaleLabels(...historyRanges[label], unit)}<svg viewBox="0 0 300 34" preserveAspectRatio="none" role="img" aria-label="${v.name} ${label} history over 30 seconds"><path class="trace" id="${v.id}-${i}-trace"/></svg></div>
      </div>`).join("")}</div></article>`,
    )
    .join("");
  icons($("fleet"));
}
renderFleet();
icons();
const cols = 40,
  rows = 24;
const home = { x: 11, y: 15 };
let rover = { ...home },
  target = null,
  route = [],
  barriers = [],
  tool = "goal",
  status = "Standby",
  running = false,
  source = "demo";
let detected = null;
let stream = null,
  clipURL = "",
  sourceVersion = 0,
  keyboardPoint = null,
  heading = 32;
const canvas = $("overlay"),
  screen = $("screen"),
  video = $("video");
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
$("fleet").onclick = (e) => {
  const btn = e.target.closest("[data-vehicle]");
  if (!btn) return;
  const v = vehicles.find((v) => v.id === btn.dataset.vehicle);
  v.online = !v.online;
  if (running) stop("Paused");
  log(v.name + " simulated link " + (v.online ? "connected" : "disconnected"));
  renderFleet();
  update();
  $("fleet")
    .querySelector('[data-vehicle="' + v.id + '"]')
    .focus({ preventScroll: true });
};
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
  clearCourse();
  selectTool("goal");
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
function navigation() {
  const id = location.hash || "#overview";
  const controllerOpen = id === "#controller";
  for (const page of document.querySelectorAll("main > section")) {
    page.hidden = controllerOpen !== (page.id === "controller");
  }
  if (controllerOpen) window.scrollTo(0, 0);
  else if (document.getElementById(id.slice(1))) document.getElementById(id.slice(1)).scrollIntoView();

  document.querySelectorAll("nav a").forEach((a) => {
    a.classList.toggle("active", a.hash === id);
    if (a.hash === id) a.setAttribute("aria-current", "location");
    else a.removeAttribute("aria-current");
  });
}
window.addEventListener("hashchange", navigation);
navigation();
new ResizeObserver(draw).observe(screen);
update();
log("Simulation ready · both vehicle links connected");
gsap.registerPlugin(ScrollTrigger);
gsap.matchMedia().add("(prefers-reduced-motion: no-preference)", () => {
  gsap.fromTo(
    ".portrait img",
    { scale: 0.95, opacity: 0.8 },
    { scale: 1, opacity: 1, duration: 0.27, ease: "power2.out" },
  );
  gsap.fromTo(
    ".section-title h2",
    { opacity: 0.84 },
    {
      opacity: 1,
      scrollTrigger: {
        trigger: "#workspace",
        start: "top 95%",
        end: "top 60%",
        scrub: true,
      },
    },
  );
});

setInterval(() => {
  if (source === "demo" || document.hidden) return;
  detected = detectRover(video);
  $("trackLabel").textContent = detected
    ? "Rover tag tracked"
    : "Tracking lost · show rover tag";
  draw();
}, 150);


const histories = new Map();
function sampleTelemetry() {
  const now = performance.now();
  for (const vehicle of vehicles) {
    vehicle.metrics.forEach(([name], index) => {
      const id = vehicle.id + "-" + index;
      const series = histories.get(id) ?? [];
      histories.set(id, series);
      const value = vehicle.online ? Number($(id).textContent) : NaN;
      series.push({time: now, value});
      while (now - series[0].time > 30000) series.shift();
      const [min, max] = historyRanges[name];
      let connected = false;
      const points = series.map(point => {
        if (!Number.isFinite(point.value)) {
          connected = false;
          return "";
        }
        const x = 300 - (now - point.time) / 100;
        const y = 32 - 30 * (point.value - min) / (max - min);
        const command = connected ? "L" : "M";
        connected = true;
        return command + x.toFixed(1) + " " + y.toFixed(1);
      });
      $(id + "-trace").setAttribute("d", points.join(" "));
    });
  }
}
sampleTelemetry();
setInterval(sampleTelemetry, 250);

const comparison = [
  {key:"speed", title:"Speed", unit:"m/s", min:0, max:1, digits:1},
  {key:"steer", title:"Steering angle", unit:"°", min:-30, max:30, digits:0}
];
for (const channel of comparison) {
  channel.history = [];
  $("comparison").insertAdjacentHTML("beforeend", `<div class="response"><h4>${channel.title}</h4><div class="readouts"><span>Model command <b id="${channel.key}-cmd"></b></span><span>Simulated feedback <b id="${channel.key}-fb"></b></span></div><div class="scaled-chart">${scaleLabels(channel.min, channel.max, channel.unit)}<svg aria-label="${channel.title} over 30 seconds" viewBox="0 0 300 50" preserveAspectRatio="none"><path class="command"/><path class="feedback"/></svg></div><small>−30 s <span>Now</span></small></div>`);
  channel.paths = $("comparison").lastElementChild.querySelectorAll("path");
}
function refreshResponse() {
  const online = vehicles[1].online;
  const speed = running ? 0.8 : 0;
  feedbackSpeed += (speed-feedbackSpeed)*0.23;
  feedbackAngle += (steeringCommand-feedbackAngle)*0.46;
  const angle = Math.round(feedbackAngle);
  $("rover-1").textContent = online ? angle : "—";
  $("rover-0").textContent = online ? feedbackSpeed.toFixed(1) : "—";
  $("dial").style.transform = `rotate(${online ? angle : 0}deg)`;
  $("dial").style.opacity = online ? 1 : 0.3;
  $("dialValue").textContent = online ? angle+"°" : "—";
  for (const c of comparison) {
    const pair = c.key === "speed" ? [speed,feedbackSpeed] : [steeringCommand,angle];
    ["cmd","fb"].forEach((id,i)=>$(c.key+"-"+id).textContent = online ? pair[i].toFixed(c.digits)+c.unit : "—");
    c.history.push(online ? pair : null);
    if(c.history.length>300) c.history.shift();
    c.paths.forEach((path,i)=>{
      const points=c.history.map((v,j)=>v ? ((j && c.history[j-1]) ? "L":"M")+ (300-c.history.length+j)+" "+(47-44*(v[i]-c.min)/(c.max-c.min)) : "");
      path.setAttribute("d",points.join(" "));
    });
  }
}
refreshResponse();
setInterval(refreshResponse,100);

const benchDevices = {
  rover: {
    values: [0, 0, 92, 32],
    actions: [
      ["Forward", 1, 0], ["Reverse", -1, 0],
      ["Steer left", 0, -30], ["Steer right", 0, 30],
    ],
  },
  scout: {
    values: [0, 12.4, 86, 48],
    actions: [
      ["Forward", 1, 0], ["Backward", -1, 0],
      ["Climb", 0, 1], ["Descend", 0, -1],
      ["Yaw left", 0, 0, -30], ["Yaw right", 0, 0, 30],
    ],
  },
};
let deviceId = "rover";
let activeTest = null;
function displayBenchValues() {
  const {values} = benchDevices[deviceId];
  values.forEach((value, i) => {
    $("bench-value-" + i).textContent = i === 0 || (deviceId === "scout" && i === 1)
      ? value.toFixed(1) : Math.round(value) % 360;
  });
}
function endTest(message) {
  if (activeTest) {
    activeTest.outcome = message.startsWith("Test complete") ? "Completed" : "Stopped";
    renderDiagnostic(activeTest);
  }
  activeTest = null;
  const device = benchDevices[deviceId];
  device.values[0] = 0;
  if (deviceId === "rover") device.values[1] = 0;
  $("benchStop").disabled = true;
  $("benchStatus").textContent = message;
  for (const button of $("benchActions").children) button.setAttribute("aria-pressed", "false");
  displayBenchValues();
}
function showDevice() {
  const v = vehicles.find(vehicle => vehicle.id === deviceId);
  $("benchRole").textContent = v.role;
  $("benchName").textContent = v.name;
  $("benchImage").src = "/assets/" + deviceId + ".webp";
  $("benchImage").alt = v.name + " side view";
  $("benchMetrics").innerHTML = v.metrics.map(([label,,unit],i) =>
    '<div class="metric"><label>'+label+'</label><strong><span id="bench-value-'+i+'"></span><small>'+unit+'</small></strong></div>').join("");
  $("benchActions").innerHTML = benchDevices[deviceId].actions.map(([label],i) =>
    '<button data-test="'+i+'">'+label+'</button>').join("");
  document.querySelectorAll("[data-device]").forEach(button =>
    button.setAttribute("aria-pressed", String(button.dataset.device === deviceId)));
  endTest("Ready to test");
  const saved = benchDevices[deviceId].lastTest;
  $("benchDiagnostic").hidden = !saved;
  if (saved) renderDiagnostic(saved);
}
document.querySelector(".device-switch").onclick = event => {
  const id = event.target.closest("[data-device]")?.dataset.device;
  if (!id || id === deviceId) return;
  endTest("Stopped");
  deviceId = id;
  showDevice();
};
$("benchActions").onclick = event => {
  const button = event.target.closest("[data-test]");
  if (!button) return;
  endTest("Ready");
  const action = benchDevices[deviceId].actions[Number(button.dataset.test)];
  const now = performance.now();
  const [, speed, turn, yaw] = action;
  const device = benchDevices[deviceId];
  let channel = "Velocity", index = 0, startValue = 0, target = speed, unit = "m/s", range = [-1, 1];
  if (!speed) {
    index = yaw ? 3 : 1;
    startValue = device.values[index];
    if (yaw) {
      channel = "Yaw change"; unit = "°"; target = yaw * 2; range = [-60, 60];
    } else if (deviceId === "scout") {
      channel = "Altitude"; unit = "m"; target = Math.max(0, startValue + turn * 2);
      range = [Math.max(0, Math.floor(startValue - 3)), Math.ceil(startValue + 3)];
    } else {
      channel = "Steering"; unit = "°"; target = turn; range = [-30, 30];
    }
  }
  const initial = yaw ? 0 : startValue;
  activeTest = {action, channel, index, unit, range, startValue, initial, target,
    feedback: initial, started: now, until: now + 2000, points: [[0, initial]], outcome: ""};
  device.lastTest = activeTest;
  renderDiagnostic(activeTest);
  $("benchStatus").textContent = "Testing · " + action[0];
  $("benchStop").disabled = false;
  button.setAttribute("aria-pressed", "true");
  displayBenchValues();
};
$("benchStop").onclick = () => endTest("Test stopped");
window.addEventListener("hashchange", () => { if (activeTest) endTest("Test stopped"); });
document.addEventListener("visibilitychange", () => { if (document.hidden && activeTest) endTest("Test stopped"); });
setInterval(() => {
  if (!activeTest) return;
  const now = Math.min(performance.now(), activeTest.until);
  const test = activeTest;
  const elapsed = (now - test.started) / 1000;
  test.feedback = test.target + (test.initial - test.target) * Math.exp(-elapsed / 0.55);
  test.points.push([elapsed, test.feedback]);
  const values = benchDevices[deviceId].values;
  if (test.index === 3) values[3] = (test.startValue + test.feedback + 360) % 360;
  else values[test.index] = test.index === 0 ? Math.abs(test.feedback) : test.feedback;
  displayBenchValues();
  renderDiagnostic(test);
  if (now === activeTest.until) endTest("Test complete · " + activeTest.action[0]);
}, 50);
const benchWheel = $("dial").cloneNode(true);
benchWheel.id = "benchWheel";
$("wheelMount").append(benchWheel);
function renderDiagnostic(test) {
  const format = n => Number(n.toFixed(test.unit === "m/s" ? 2 : 1)) + test.unit;
  $("benchDiagnostic").hidden = false;
  $("diagnosticTitle").textContent = test.channel + " response";
  $("benchCommand").textContent = format(test.target);
  $("benchFeedback").textContent = format(test.feedback);
  $("wheelMount").hidden = test.channel !== "Steering";
  benchWheel.style.transform = "rotate(" + test.feedback + "deg)";
  const [min, max] = test.range;
  const y = value => 47 - 44 * (value - min) / (max - min);
  $("diagnosticScale").innerHTML = scaleLabels(min, max, test.unit);
  const endX = test.points.at(-1)[0] * 150;
  $("commandPath").setAttribute("d", `M0 ${y(test.target)} H${endX}`);
  $("feedbackPath").setAttribute("d", test.points.map(([time, value], i) =>
    (i ? "L" : "M") + (time * 150).toFixed(2) + " " + y(value).toFixed(2)).join(" "));
  $("testResult").textContent = test.outcome
    ? test.outcome + " · " + test.action[0] + " · Requested " + format(test.target) + " · Reached " + format(test.feedback) + " · Absolute error " + format(Math.abs(test.target - test.feedback))
    : "";
}
showDevice();
