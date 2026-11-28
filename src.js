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
