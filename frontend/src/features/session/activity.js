import { $ } from "../../shared/dom.js";
import { clock } from "./timers.js";
$("moreEvents").onclick = () => {
  const expanded = $("events").classList.toggle("expanded");
  $("moreEvents").setAttribute("aria-expanded", String(expanded));
  $("moreEvents").textContent = expanded ? "Show latest 10" : "View all activity";
};
export function log(text) {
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
