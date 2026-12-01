import { $ } from "../../shared/dom.js";
import { vehicles } from "../fleet/fleet.js";
import { scaleLabels } from "../../shared/charts.js";
import { historyRanges } from "../fleet/fleet.js";
import { roverTelemetry } from "../mission/mission.js";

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
  $("comparison").insertAdjacentHTML("beforeend", `<article class="response"><h3>${channel.title}</h3><div class="readouts"><span>Command <b id="${channel.key}-cmd"></b></span><span>Sim. feedback <b id="${channel.key}-fb"></b></span></div><div class="scaled-chart">${scaleLabels(channel.min, channel.max, channel.unit)}<svg aria-label="${channel.title} over 30 seconds" role="img" viewBox="0 0 300 50" preserveAspectRatio="none"><path class="command"/><path class="feedback"/></svg></div><small>−30 s <span>Now</span></small></article>`);
  channel.paths = $("comparison").lastElementChild.querySelectorAll("path");
}
function renderRoverResponse({ online, command, feedback }) {
  const { speed, steering: steeringCommand } = command;
  const { speed: feedbackSpeed, steering: angle } = feedback;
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
roverTelemetry.subscribe(renderRoverResponse);
