import { $ } from "../../shared/dom.js";
import { drawRoverTrack } from "../camera/car-overlay.js";
import { paintDepth } from "../camera/depth-map.js";
import { frameFit } from "../camera/video-frame.js";
import { decodeDepth } from "./recorder.js";

// The review decoder never replaces the station source or feeds inference.
// A user-supplied original is attached to one pass only.
export function bindSessionPreview() {
  const canvas = $("sessionPreview"), caption = $("previewCaption");
  const attach = $("attachVideo"), file = $("reviewFile");
  const heatmap = document.createElement("canvas");
  const context = canvas.getContext("2d");
  let media = null, entry = null, startedMs = 0, depthOnly = false, error = "";

  function detach() {
    if (!media) return;
    media.onloadeddata = media.onseeked = media.onerror = null;
    URL.revokeObjectURL(media.src);
    media.removeAttribute("src");
    media.load();
    media = null;
  }

  function draw() {
    if (!entry) return;
    const { id, observations } = entry;
    const track = observations.findLast((o) => o.kind === "tracking" && o.overlay)?.overlay;
    const raw = depthOnly && observations.find((o) => o.depthF32LE);
    const device = id.source === "device";
    const time = Math.max(0, (device ? id.arrivalMs - startedMs : id.mediaMs) / 1000);
    canvas.width = 368;
    canvas.height = Math.round(Math.max(140, Math.min(340, canvas.width * id.height / id.width)));
    const fit = frameFit(id, canvas.width, canvas.height);
    const image = (source) => context.drawImage(source, fit.left, fit.top, fit.width, fit.height);
    attach.hidden = !!raw || id.source === "images";
    attach.textContent = media ? "Detach video" : "Attach video";
    canvas.hidden = false;
    if (raw) {
      paintDepth(heatmap, { ...raw, depth: decodeDepth(raw) });
      image(heatmap);
      canvas.dataset.view = "depth";
      caption.textContent = "Recorded relative depth · yellow near, purple far";
      return;
    }
    canvas.dataset.view = "diagram";
    caption.textContent = error || (track ? "Recorded coordinates only" : "No recorded overlay for this frame");
    if (media) {
      if (media.readyState < 2 || media.seeking) {
        caption.textContent = "Loading video frame…";
      } else if (media.videoWidth !== id.width || media.videoHeight !== id.height || time > media.duration) {
        caption.textContent = "Video dimensions or time do not match this frame.";
      } else if (Math.abs(media.currentTime - time) > 0.001) {
        caption.textContent = "Seeking…";
        media.currentTime = time;
      } else {
        image(media);
        canvas.dataset.view = device ? "camera" : "clip";
        caption.textContent = device ? "Approximate camera time · aligned by arrival" : "Attached video · this pass only";
      }
    }
    if (track) {
      drawRoverTrack(context, { ...track, candidates: track.candidates ?? [] }, null,
        id, canvas.width, canvas.height, track.wheels, track.heading);
    } else if (canvas.dataset.view === "diagram") canvas.hidden = true;
  }

  function link(blob) {
    if (!entry) return;
    detach();
    error = "";
    media = document.createElement("video");
    media.muted = media.playsInline = true;
    media.onloadeddata = media.onseeked = draw;
    media.onerror = () => {
      detach();
      error = "Cannot read this video. Choose the original or the saved camera file.";
      draw();
    };
    media.src = URL.createObjectURL(blob);
    draw();
  }

  attach.onclick = () => {
    if (!media) return file.click();
    detach();
    draw();
  };
  file.onchange = () => {
    if (file.files[0]) link(file.files[0]);
    file.value = "";
  };

  return {
    link,
    show(next, start, depth) {
      if (entry?.id.epoch !== next.id.epoch) {
        detach();
        error = "";
      }
      entry = next;
      startedMs = start;
      depthOnly = depth;
      draw();
    },
    clear() {
      detach();
      entry = null;
      canvas.hidden = true;
      canvas.width = heatmap.width = 1;
      delete canvas.dataset.view;
      caption.textContent = "";
    },
  };
}
