import { $ } from "./dom.js";
import { vehicles } from "./fleet.js";
import { scaleLabels } from "./charts.js";
import { historyRanges } from "./fleet.js";
import { running, steeringCommand } from "./mission.js";
let feedbackSpeed = 0;
let feedbackAngle = 0;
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
