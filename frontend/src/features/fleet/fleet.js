import { $, icon, icons } from "../../shared/dom.js";
import { log } from "../session/activity.js";
import { scaleLabels } from "../../shared/charts.js";
export const vehicles = [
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
export const historyRanges = {Speed:[0,1], Altitude:[0,20], Steering:[-30,30], Battery:[0,100], Heading:[0,360]};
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

export function bindFleet(onPause, onChange) {
  $("fleet").onclick = (e) => {
    const btn = e.target.closest("[data-vehicle]");
    if (!btn) return;
    const v = vehicles.find((v) => v.id === btn.dataset.vehicle);
    v.online = !v.online;
    onPause();
    log(v.name + " simulated link " + (v.online ? "connected" : "disconnected"));
    renderFleet();
    onChange();
    $("fleet")
      .querySelector('[data-vehicle="' + v.id + '"]')
      .focus({ preventScroll: true });
  };
}
