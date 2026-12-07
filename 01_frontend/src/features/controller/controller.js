import { $ } from "../../shared/dom.js";
import { vehicles } from "../fleet/fleet.js";
import { scaleLabels } from "../../shared/charts.js";
const benchDevices = {
  rover: {
    values: [0, 0, 92, 32],
    graphs: {
      0: { label: "Velocity", unit: "m/s", range: [-1, 1] },
      1: { label: "Steering", unit: "°", range: [-30, 30] },
    },
    actions: [
      ["Forward", 1, 0], ["Reverse", -1, 0],
      ["Steer left", 0, -30], ["Steer right", 0, 30],
    ],
  },
  scout: {
    values: [0, 12.4, 86, 48],
    graphs: {
      0: { label: "Velocity", unit: "m/s", range: [-1, 1] },
      1: { label: "Altitude", unit: "m", range: [9, 16] },
      3: { label: "Yaw change", unit: "°", range: [-60, 60] },
    },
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
  renderGraphs();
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
  const index = speed ? 0 : (yaw ? 3 : 1);
  const graph = device.graphs[index];
  const { label: channel, unit } = graph;
  let startValue = 0, target = speed, range = graph.range;
  if (!speed) {
    startValue = device.values[index];
    if (yaw) {
      target = yaw * 2;
    } else if (deviceId === "scout") {
      target = Math.max(0, startValue + turn * 2);
      range = [Math.max(0, Math.floor(startValue - 3)), Math.ceil(startValue + 3)];
    } else {
      target = turn;
    }
  }
  const initial = yaw ? 0 : startValue;
  activeTest = {action, channel, index, unit, range, startValue, initial, target,
    feedback: initial, started: now, until: now + 2000, points: [[0, initial]], outcome: ""};
  device.lastTest = activeTest;
  graph.test = activeTest;
  renderGraphs();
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
  updateGraph(test);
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
  $("testResult").textContent = test.outcome
    ? test.outcome + " · " + test.action[0] + " · Requested " + format(test.target) + " · Reached " + format(test.feedback) + " · Absolute error " + format(Math.abs(test.target - test.feedback))
    : "";
}

function renderGraphs() {
  const graphs = Object.values(benchDevices[deviceId].graphs);
  $("benchGraphs").innerHTML = graphs.map(({ label, unit, range, test }) => `
    <article class="bench-graph response" data-channel="${label}">
      <h3>${label}${test ? ` <span>· ${test.action[0]}</span>` : ""}</h3>
      <div class="scaled-chart">
        ${scaleLabels(...(test?.range ?? range), unit)}
        <div class="bench-plot">
          <svg viewBox="0 0 300 100" preserveAspectRatio="none" role="img" aria-label="${label} over two seconds">
            <path class="command" />
            <path class="feedback" />
          </svg>
          ${test ? "" : '<p class="bench-plot-empty">Run an action test to plot a response</p>'}
          <small><span>0 s</span><span>1 s</span><span>2 s</span></small>
        </div>
      </div>
    </article>`).join("");
  for (const { test } of graphs) {
    if (test) updateGraph(test);
  }
}

function updateGraph(test) {
  const chart = $("benchGraphs").querySelector(`[data-channel="${test.channel}"]`);
  const [min, max] = test.range;
  const y = value => 96 - 92 * (value - min) / (max - min);
  const endX = test.points.at(-1)[0] * 150;
  chart.querySelector(".command").setAttribute("d", `M0 ${y(test.target)} H${endX}`);
  chart.querySelector(".feedback").setAttribute("d", test.points.map(([time, value], i) =>
    `${i ? "L" : "M"}${(time * 150).toFixed(2)} ${y(value).toFixed(2)}`).join(" "));
}
showDevice();
