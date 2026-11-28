import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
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
