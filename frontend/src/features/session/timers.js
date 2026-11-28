import { $ } from "../../shared/dom.js";
const start = performance.now();
function duration(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, "0")).join(":");
}
export const clock = () => duration(performance.now() - start);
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
setInterval(updateTimers, 250);
