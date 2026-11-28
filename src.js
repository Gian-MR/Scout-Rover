import "@fontsource-variable/geist";
import "@fontsource/ibm-plex-mono/400.css";
import "./style.css";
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
$("fleet").onclick = (e) => {
  const btn = e.target.closest("[data-vehicle]");
  if (!btn) return;
  const v = vehicles.find((v) => v.id === btn.dataset.vehicle);
  v.online = !v.online;

  log(v.name + " simulated link " + (v.online ? "connected" : "disconnected"));
  renderFleet();

  $("fleet")
    .querySelector('[data-vehicle="' + v.id + '"]')
    .focus({ preventScroll: true });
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
