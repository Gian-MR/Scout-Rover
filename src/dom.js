export const $ = (id) => document.getElementById(id);
export const icon = (name) => '<i aria-hidden="true" data-icon="' + name + '"></i>';
export function icons(root = document) {
  root
    .querySelectorAll("[data-icon]")
    .forEach((el) =>
      el.style.setProperty("--icon", "url(/icons/" + el.dataset.icon + ".svg)"),
    );
}
