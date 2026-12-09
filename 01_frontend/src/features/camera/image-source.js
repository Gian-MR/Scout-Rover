import { $ } from "../../shared/dom.js";

const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const imageExtension = /\.(avif|bmp|gif|heic|heif|jpe?g|png|svg|webp)$/i;
const pathOf = (file) => file.webkitRelativePath || file.name;

async function decode(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    if (!canvas.width || !canvas.height) throw new Error("Empty image");
    canvas.getContext("2d").drawImage(image, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function bindImageSource(onFrameChange) {
  const toolbar = $("imageToolbar");
  const previous = $("previousImage");
  const next = $("nextImage");
  const position = $("imagePosition");
  const status = $("imageStatus");
  let canvas = $("stillImage");
  let entries = [];
  let index = -1;
  let frame = null;
  let request = 0;
  let loading = false;

  function updateControls(message = "") {
    previous.disabled = loading || index <= 0;
    next.disabled = loading || index === -1 || index >= entries.length - 1;
    const filename = entries[index]?.name;
    position.textContent = filename ? `${filename} · ${index + 1} of ${entries.length}` : "";
    position.title = filename ?? "";
    status.hidden = !message;
    status.textContent = message;
  }

  async function select(queue, start, direction, replacing) {
    const current = ++request;
    loading = true;
    updateControls("Opening image…");
    let skipped = 0;

    for (let i = start; i >= 0 && i < queue.length; i += direction) {
      let drawable;
      try {
        drawable = await decode(queue[i]);
      } catch {
        if (current !== request) return;
        skipped++;
        queue.splice(i, 1);
        if (!replacing && i < index) index--;
        if (direction > 0) i--;
        continue;
      }
      if (current !== request) return;
      if (replacing) entries = queue;
      index = i;
      drawable.id = canvas.id;
      drawable.setAttribute("role", "img");
      drawable.setAttribute("aria-label", queue[i].name);
      canvas.replaceWith(drawable);
      canvas = drawable;
      frame = { drawable, key: current, still: true, width: drawable.width, height: drawable.height };
      loading = false;
      updateControls(skipped ? "Skipped unreadable images." : "");
      onFrameChange(frame, queue[i], replacing);
      return;
    }

    loading = false;
    updateControls(replacing ? "No readable images found." : "No more readable images in this direction.");
  }

  for (const [button, input] of [
    [$("openImages"), $("imageFiles")],
    [$("openImageFolder"), $("imageFolder")],
  ]) {
    button.onclick = () => input.click();
    input.onchange = () => {
      const files = Array.from(input.files);
      input.value = "";
      if (toolbar.hidden || !files.length) return;
      void select(
        files.filter((file) => file.type.startsWith("image/") || imageExtension.test(file.name))
          .sort((a, b) => order.compare(pathOf(a), pathOf(b))),
        0, 1, true,
      );
    };
  }

  previous.onclick = () => void select(entries, index - 1, -1, false);
  next.onclick = () => void select(entries, index + 1, 1, false);
  return {
    get frame() { return frame; },
    setActive(active) {
      toolbar.hidden = !active;
      if (active) return;
      request++;
      loading = false;
      entries = [];
      index = -1;
      frame = null;
      canvas.hidden = true;
      canvas.width = canvas.height = 1;
      updateControls();
    },
  };
}
