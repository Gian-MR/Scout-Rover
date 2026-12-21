import { $ } from "../../shared/dom.js";
import { createRecorder, readSession, recordingLimit, sessionReport } from "./recorder.js";
import { bindSessionPreview } from "./session-preview.js";

function download(blob, name) {
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function bindSessionPanel(video) {
  const panel = $("sessionPanel"), status = $("sessionStatus"), count = $("sessionCount");
  const record = $("recordSession"), open = $("openSession"), file = $("sessionFile");
  const frame = $("sessionFrame"), includeVideo = $("recordVideo");
  const depthToggle = $("reviewDepth"), includeDepth = $("recordDepth");
  const preview = bindSessionPreview();
  const recorder = createRecorder({ onLimit: finish });
  let source = "demo", data = null, media = null, clip = null;
  let importing = false;
  let depthFrames = [], depthOnly = false;

  function render() {
    const active = recorder.active;
    const busy = importing || (media !== null && !active);
    panel.hidden = source === "demo" && !data && !active;
    $("recordOptions").hidden = active || !!data || busy;
    $("videoOption").hidden = source !== "device" || !window.MediaRecorder;
    record.hidden = !!data;
    record.disabled = busy || source === "demo";
    record.textContent = active ? "Stop recording" : "Record";
    open.hidden = !!data || active;
    open.disabled = busy;
    $("saveSession").hidden = !data;
    $("saveVideo").hidden = !clip;
    $("clearSession").hidden = !data;
    $("clearSession").disabled = busy;
    $("sessionReview").hidden = !data?.frames.length;
    if (!data && !active) {
      count.textContent = "";
      status.textContent = "Frame metadata stays in this tab until you save it. Limits are 60,000 frames or 64 MB.";
    }
  }

  function review() {
    const index = depthOnly ? depthFrames[frame.valueAsNumber - 1] : frame.valueAsNumber - 1;
    const entry = data.frames[index];
    const { id, observations } = entry;
    preview.show(entry, data.startedMs, depthOnly);
    const time = id.mediaMs === null ? "Photo" : (id.mediaMs / 1000).toFixed(3) + " s";
    const results = observations.map((o) => (o.state ?? o.kind) + " " + Math.round(o.completedMs - id.arrivalMs) + " ms");
    $("frameReadout").textContent = `Frame ${index + 1} of ${data.frames.length} · ${time} · pass ${id.epoch} · ${results.join(", ") || "No results"}`;
  }

  function filterDepth(show) {
    const current = depthOnly ? depthFrames[frame.valueAsNumber - 1] : frame.valueAsNumber - 1;
    depthOnly = show;
    depthToggle.setAttribute("aria-pressed", String(show));
    depthToggle.textContent = show ? "All frames" : "Depth samples";
    frame.max = show ? depthFrames.length : data.frames.length;
    const next = show ? depthFrames.findIndex((index) => index >= current) : current;
    frame.value = next < 0 ? frame.max : next + 1;
    review();
  }

  depthToggle.onclick = () => filterDepth(!depthOnly);

  function finish(saved) {
    data = saved;
    if (media?.state === "recording") media.stop();
    const { frames, tracking, presentedGaps } = sessionReport(saved);
    const age = tracking.count ? Math.round(tracking.p95Ms) + " ms" : "unavailable";
    count.textContent = frames + " frames";
    status.textContent = (saved.reason === "limit" ? "Limit reached. " : "") +
      `${tracking.freshHz.toFixed(1)} fresh results/s · p95 age ${age} · ${tracking.missed} without tracking · ${presentedGaps} skipped by browser`;
    render();
    if (frames) {
      depthFrames = [];
      saved.frames.forEach(({ observations }, index) => {
        if (observations.some((o) => o.depthF32LE)) depthFrames.push(index);
      });
      depthToggle.hidden = !depthFrames.length;
      depthOnly = false;
      frame.value = 1;
      filterDepth(false);
    }
  }

  // The stream comes from getUserMedia({ audio: false }). Never stop camera
  // tracks when saving the optional sidecar.
  function startVideo() {
    const chunks = [];
    let bytes = 0, failed = false;
    const writer = new MediaRecorder(new MediaStream(video.srcObject.getVideoTracks()));
    writer.ondataavailable = ({ data }) => {
      bytes += data.size;
      if (bytes <= recordingLimit) chunks.push(data);
      else {
        failed = true;
        if (recorder.active) finish(recorder.stop("limit"));
      }
    };
    writer.onerror = () => { failed = true; };
    writer.onstop = () => {
      media = null;
      if (recorder.active) finish(recorder.stop("camera"));
      if (failed || !bytes) status.textContent += " Video unavailable. Metadata is still available.";
      else {
        clip = new Blob(chunks, { type: writer.mimeType });
        preview.link(clip);
      }
      render();
    };
    writer.start(1000);
    media = writer;
  }

  record.onclick = () => {
    if (recorder.active) return finish(recorder.stop());
    if (source === "device" && includeVideo.checked && !includeVideo.parentElement.hidden) {
      try { startVideo(); } catch {
        status.textContent = "Camera video unavailable. Wait for the camera or uncheck video to record metadata.";
        return;
      }
    }
    recorder.start({ overlays: $("recordOverlays").checked, video: !!media, rawDepth: includeDepth.checked });
    status.textContent = media ? "Recording metadata and silent video. Video limit is 64 MB." : "Recording frame metadata.";
    count.textContent = "Recording";
    render();
  };
  open.onclick = () => file.click();
  file.onchange = async () => {
    const input = file.files[0];
    file.value = "";
    if (!input) return;
    importing = true;
    render();
    try {
      if (input.size > recordingLimit) throw new Error();
      finish(readSession(await input.text()));
    } catch {
      importing = false;
      render();
      status.textContent = "Could not open session. Choose a Scout JSON file under 64 MB.";
      return;
    }
    importing = false;
    render();
  };
  frame.oninput = review;
  $("saveSession").onclick = () => download(new Blob([JSON.stringify(data)], { type: "application/json" }), "scout-session.json");
  $("saveVideo").onclick = () => download(clip, clip.type.includes("mp4") ? "scout-camera.mp4" : "scout-camera.webm");
  $("clearSession").onclick = () => {
    recorder.clear();
    preview.clear();
    depthFrames = [];
    data = clip = null;
    $("frameReadout").textContent = "";
    includeDepth.checked = includeVideo.checked = $("recordOverlays").checked = false;
    render();
    if (!panel.hidden) record.focus();
  };
  render();
  return {
    changeSource(next) {
      if (recorder.active && (media || next === "demo")) finish(recorder.stop("source"));
      source = next;
      includeVideo.checked = false;
      render();
    },
    capture(frame, enabled) {
      if (!recorder.active || !frame) return;
      recorder.capture(frame, enabled);
      if (recorder.size % 10 === 0) count.textContent = recorder.size + " frames";
    },
    observe: recorder.observe,
  };
}
