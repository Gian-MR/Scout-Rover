import { extractContacts } from "../../../../vision/rover-tracking/extract-contacts.js";
import { gridPose, losi } from "../../../../vision/mapping/rover-pose.js";
import { $ } from "../../shared/dom.js";
import { cameraFoot, createGridStream, tileCorners } from "./grid-stream.js";

const longEdge = 720;
const maxTrail = 600;
const maxPoseAge = 1000;
const seams = ["no lines", "too few lines", "weak grid support", "singular grid", "invalid camera seed"];

function explain(reason, calibrated) {
  if (reason === "ambiguous grid step") return "The camera moved too fast to follow the tiles.";
  if (reason === "video gap") return "The video skipped too long to follow the tiles.";
  if (reason === "held too long") return "The marked frame is too old. Mark a new one.";
  if (seams.includes(reason)) {
    return calibrated ? "The tile seams went out of view." : "No tile grid fits those corners. Mark them again.";
  }
  return "Floor tracking needs the local station server.";
}

export function bindFloorMap({ clock, isReplay, pause, play, redraw }) {
  const panel = $("floorPanel"), status = $("floorStatus"), map = $("floorMap");
  const setup = $("floorSetup"), stopButton = $("floorStop");
  const dialog = $("floorDialog"), picker = $("floorCorners"), prompt = $("floorPrompt");
  const start = $("floorStart"), undo = $("floorUndo"), outside = $("floorOutside");
  const latest = document.createElement("canvas"), latestContext = latest.getContext("2d");
  const work = document.createElement("canvas"), workContext = work.getContext("2d", { willReadFrequently: true });
  const crop = document.createElement("canvas"), cropContext = crop.getContext("2d", { willReadFrequently: true });
  const still = document.createElement("canvas");
  const stream = createGridStream(receive);
  let sample = null, seed = null, session = null, marking = null;
  let grid = null, pose = null, poseAt = -Infinity, reason = null, anchored = false;
  let roverTrail = [], cameraTrail = [];

  const metres = (value) => value.toFixed(2);
  const setText = (element, value) => { if (element.textContent !== value) element.textContent = value; };

  function show(state, message) {
    panel.dataset.state = state;
    setText(status, message);
    stopButton.hidden = !stream.active && !seed;
    setup.textContent = seed || state === "lost" ? "Reset floor grid" : "Set floor grid";
    render();
  }

  function clearRun() {
    session = crypto.randomUUID();
    grid = pose = reason = null;
    poseAt = -Infinity;
    anchored = false;
    roverTrail = [];
    cameraTrail = [];
  }

  function idle() {
    show("idle", "Mark one square floor tile to map the yellow Losi in metres.");
  }

  // Forget the calibration too. It belongs to one camera or clip.
  function clear() {
    stream.stop();
    sample = seed = marking = null;
    if (dialog.open) dialog.close();
    clearRun();
    idle();
    redraw();
  }

  const replayHint = () => {
    const seconds = seed.time / 1000;
    return `Tracking restarts when the video passes ${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, "0")}.`;
  };

  // A seek or loop breaks the frame sequence. A recording shows the marked
  // frame again, so its calibration can be reused there. A camera cannot.
  function interrupt() {
    sample = null;
    const running = stream.active || stream.holding;
    stream.stop();
    if (marking) {
      marking = null;
      if (dialog.open) dialog.close();
    }
    if (!running && !seed) return;
    clearRun();
    if (seed && isReplay()) show("waiting", replayHint());
    else {
      seed = null;
      show("lost", "The camera feed was interrupted. Set the floor grid again.");
    }
    redraw();
  }

  // Copy the detector's own pixels so the grid, boxes and wheels share a frame.
  function capture({ canvas, media, boxes, rover, locked }) {
    const scale = Math.min(1, longEdge / Math.max(canvas.width, canvas.height));
    const width = Math.round(canvas.width * scale), height = Math.round(canvas.height * scale);
    if (work.width !== width) work.width = width;
    if (work.height !== height) work.height = height;
    workContext.drawImage(canvas, 0, 0, width, height);
    const { data } = workContext.getImageData(0, 0, width, height);
    const gray = new Uint8Array(width * height);
    for (let i = 0; i < gray.length; i++) {
      gray[i] = (data[4 * i] * 77 + data[4 * i + 1] * 150 + data[4 * i + 2] * 29 + 128) >> 8;
    }
    const clamp = (value, limit) => Math.max(0, Math.min(limit, value));
    const pixels = ({ x, y, width: w, height: h }, right, bottom) =>
      [clamp(x, 1) * right, clamp(y, 1) * bottom, clamp(x + w, 1) * right, clamp(y + h, 1) * bottom];
    const regions = boxes.map((box) => pixels(box, width, height)).filter(([x, y, r, b]) => r > x && b > y);

    // A lock decides which car to measure. Without one, look for the Losi's
    // paint, since a close pass can drop the lock while the car is in view.
    const crops = [];
    for (const car of rover ? [rover] : locked ? [] : boxes) {
      const [x, y, right, bottom] = pixels(car, canvas.width, canvas.height).map(Math.round);
      const w = right - x, h = bottom - y;
      if (Math.min(w, h) < 36) continue;
      const shrink = Math.min(1, 160 / Math.max(w, h));
      crop.width = Math.round(w * shrink);
      crop.height = Math.round(h * shrink);
      cropContext.imageSmoothingQuality = "high";
      cropContext.drawImage(canvas, x, y, w, h, 0, 0, crop.width, crop.height);
      const { data } = cropContext.getImageData(0, 0, crop.width, crop.height);
      const box = [x, y, right, bottom].map((v, i) => v * (i % 2 ? height / canvas.height : width / canvas.width));
      crops.push({ box, width: crop.width, height: crop.height, data });
    }
    const contacts = crops.length ? { ...extractContacts(crops), locked } : { reason: "No car" };
    return { width, height, gray, boxes: regions, contacts, time: media.id.mediaMs };
  }

  function sender(frame, at) {
    const id = session;
    // Held frames are captured before the corners exist, so read the seed late.
    return async (seq) => {
      const calibration = seq ? {} : { seed: { corners: seed.corners, focal: seed.focal } };
      const response = await fetch("/api/vision/grid", {
        method: "POST",
        body: frame.gray,
        signal: AbortSignal.timeout(15000),
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Grid": JSON.stringify({
            id, seq, timeMs: frame.time, width: frame.width, height: frame.height, boxes: frame.boxes, ...calibration,
          }),
        },
      });
      return { ...await response.json(), frame, at };
    };
  }

  function receive(result) {
    if (result.state === "lost") {
      const message = explain(result.reason, anchored);
      const reusable = seed && anchored && isReplay();
      if (!reusable) seed = null;
      if (marking) {
        marking = null;
        if (dialog.open) dialog.close();
      }
      clearRun();
      show("lost", reusable ? `${message} ${replayHint()}` : message);
      redraw();
      return;
    }
    anchored = true;
    grid = result;
    const { frame, at } = result, { tile } = seed;
    const foot = cameraFoot(result);
    if (foot) follow(cameraTrail, { x: foot[0] * tile, y: -foot[1] * tile });
    const { contacts } = frame;
    const fit = contacts.wheels ? gridPose({
      grid: result, wheels: contacts.wheels, front: contacts.front, width: frame.width, height: frame.height,
      tile, vehicle: losi, time: frame.time, epoch: 0,
    }) : contacts;
    reason = fit.pose ? null : contacts.locked && fit.reason === "No paint match" ? "Other car" : fit.reason;
    if (fit.pose) {
      pose = fit.pose;
      poseAt = at;
      follow(roverTrail, { x: pose.x, y: pose.y });
    }
    refresh();
    redraw();
  }

  function follow(trail, point) {
    const previous = trail.at(-1);
    if (previous && Math.hypot(point.x - previous.x, point.y - previous.y) < 0.02) return;
    trail.push(point);
    if (trail.length > maxTrail) trail.shift();
  }

  const visible = () => pose && clock.now() - poseAt <= maxPoseAge;

  function refresh() {
    if (!grid) return;
    if (stream.behind) return show("starting", "Catching up with the camera.");
    show("tracking", visible() ? "Tracking the floor and rover." :
      reason === "Other car" ? "Floor locked. Position works only with the yellow Losi for now." :
      ["No car", "No paint match"].includes(reason) ? "Floor locked. Looking for the yellow Losi." :
      "Floor locked. Looking for all four wheels.");
  }

  function render() {
    const placed = !!grid && visible(), foot = grid && cameraTrail.at(-1);
    setText($("floorPosition"), placed ? `${metres(pose.x)} / ${metres(pose.y)} m` : "—");
    const degrees = placed && Number.isFinite(pose.heading) ? Math.round(pose.heading * 180 / Math.PI + 360) % 360 : null;
    setText($("floorHeading"), degrees === null ? "—" : `${degrees}°`);
    setText($("floorCamera"), foot ? `${metres(foot.x)} / ${metres(foot.y)} m` : "—");
    map.hidden = !grid;
    if (grid) drawMap(placed);
  }

  function drawMap(placed) {
    const { width: w, height: h } = map.getBoundingClientRect();
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(w * dpr), pixelHeight = Math.round(h * dpr);
    if (map.width !== pixelWidth) map.width = pixelWidth;
    if (map.height !== pixelHeight) map.height = pixelHeight;
    const ctx = map.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const { tile } = seed;
    const points = [{ x: 0, y: 0 }, { x: tile, y: -tile }, ...roverTrail, ...cameraTrail];
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const scale = Math.min(w / Math.max(2.4, maxX - minX + 0.8), h / Math.max(1.8, maxY - minY + 0.8));
    const left = w / 2 - scale * (minX + maxX) / 2, top = h / 2 + scale * (minY + maxY) / 2;
    const at = ({ x, y }) => [left + x * scale, top - y * scale];

    ctx.lineWidth = 1;
    ctx.strokeStyle = "#2b3436";
    ctx.beginPath();
    // Skip lines when a long trail makes tiles only a few pixels wide.
    const step = tile * scale * Math.ceil(8 / (tile * scale));
    for (let x = ((left % step) + step) % step; x < w; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    for (let y = ((top % step) + step) % step; y < h; y += step) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();
    ctx.strokeStyle = "#6f7f7b";
    ctx.strokeRect(left, top, tile * scale, tile * scale);

    function path(trail, color) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      trail.forEach((p, i) => ctx[i ? "lineTo" : "moveTo"](...at(p)));
      ctx.stroke();
    }
    path(cameraTrail, "#ffbd5580");
    path(roverTrail, "#a1f5ca80");
    ctx.font = '11px "IBM Plex Mono", monospace';
    const camera = cameraTrail.at(-1);
    if (camera) {
      const [x, y] = at(camera);
      ctx.fillStyle = "#ffbd55";
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, 2 * Math.PI);
      ctx.fill();
      ctx.textAlign = x > w - 60 ? "right" : "left";
      ctx.fillText("Camera", x + (x > w - 60 ? -8 : 8), Math.max(12, y + 4));
    }
    if (!pose) return;
    ctx.save();
    ctx.translate(...at(pose));
    ctx.rotate(pose.heading ?? pose.axis);
    ctx.strokeStyle = ctx.fillStyle = "#a1f5ca";
    ctx.lineWidth = 2;
    // Hollow and faded while the last position is out of date.
    ctx.globalAlpha = placed ? 1 : 0.4;
    const width = losi.track * scale, length = losi.wheelbase * scale;
    ctx.strokeRect(-width / 2, -length / 2, width, length);
    if (placed && pose.heading !== null) {
      ctx.beginPath();
      ctx.moveTo(0, -length / 2);
      ctx.lineTo(width / 4, 0);
      ctx.lineTo(-width / 4, 0);
      ctx.fill();
    }
    ctx.restore();
  }

  // The fitted grid on the video lets the operator catch a one-tile slip.
  function draw(ctx, viewport) {
    if (!grid || stream.behind || clock.now() - grid.at > 400) return;
    const { width, height } = grid.frame;
    const [a, b, c] = grid.toGrid;
    const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
    // Columns of the inverse, up to a scale that cancels when dividing.
    const columns = [cross(b, c), cross(c, a), cross(a, b)];
    const sign = Math.sign(a[0] * columns[0][0] + a[1] * columns[0][1] + a[2] * columns[0][2]);
    const pixel = (u, v) => {
      const [x, y, z] = [0, 1, 2].map((i) => sign * (columns[0][i] * u + columns[1][i] * v + columns[2][i]));
      return z > 0 ? [viewport.left + x / z / width * viewport.width, viewport.top + y / z / height * viewport.height] : null;
    };
    ctx.save();
    ctx.beginPath();
    ctx.rect(viewport.left, viewport.top, viewport.width, viewport.height);
    ctx.clip();
    ctx.lineWidth = 1;
    ctx.strokeStyle = "#a1f5ca70";
    const line = (p, q) => {
      const from = pixel(...p), to = pixel(...q);
      if (!from || !to) return;
      ctx.beginPath();
      ctx.moveTo(...from);
      ctx.lineTo(...to);
      ctx.stroke();
    };
    for (let i = -1; i <= 2; i++) for (let j = -1; j < 2; j++) {
      line([i, j], [i, j + 1]);
      line([j, i], [j + 1, i]);
    }
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#a1f5ca";
    for (const [p, q] of [[[0, 0], [1, 0]], [[1, 0], [1, 1]], [[1, 1], [0, 1]], [[0, 1], [0, 0]]]) line(p, q);
    ctx.restore();
  }

  function push(entry) {
    void stream.sample(entry.media.id.mediaMs, sender(capture(entry), entry.sampledAt));
  }

  function onDetections({ media, frame, boxes, rover, locked, sampledAt }) {
    const time = media.id?.mediaMs;
    if (!Number.isFinite(time)) return;
    if (latest.width !== frame.width) latest.width = frame.width;
    if (latest.height !== frame.height) latest.height = frame.height;
    latestContext.drawImage(frame, 0, 0);
    sample = { canvas: latest, media, boxes, rover, locked, sampledAt };
    if (!stream.active && !stream.holding && seed && isReplay() && time >= seed.time && time - seed.time < 100) {
      clearRun();
      void stream.start();
      show("starting", "Finding the tile grid.");
    }
    if (stream.wants(time)) push(sample);
  }

  function paintPicker() {
    const { points, cursor, margin } = marking;
    const width = Math.round(still.width * (1 + 2 * margin)), height = Math.round(still.height * (1 + 2 * margin));
    if (picker.width !== width) picker.width = width;
    if (picker.height !== height) picker.height = height;
    const ctx = picker.getContext("2d");
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.translate(margin * still.width, margin * still.height);
    ctx.drawImage(still, 0, 0);
    ctx.strokeStyle = ctx.fillStyle = "#a1f5ca";
    ctx.lineWidth = 2;
    ctx.beginPath();
    points.forEach((p, i) => ctx[i ? "lineTo" : "moveTo"](...p));
    if (points.length === 4) ctx.closePath();
    ctx.stroke();
    for (const [x, y] of points) {
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, 2 * Math.PI);
      ctx.moveTo(x + 1.5, y);
      ctx.arc(x, y, 1.5, 0, 2 * Math.PI);
      ctx.stroke();
    }
    if (cursor) {
      const [x, y] = cursor;
      ctx.strokeStyle = "#ffbd55";
      ctx.beginPath();
      ctx.moveTo(x - 12, y); ctx.lineTo(x + 12, y);
      ctx.moveTo(x, y - 12); ctx.lineTo(x, y + 12);
      ctx.stroke();
    }
    const valid = points.length === 4 && tileCorners(points);
    undo.disabled = !points.length;
    start.disabled = !valid;
    setText(prompt, points.length < 4 ? `${points.length} of 4 corners marked` :
      valid ? "Ready to track" : "Those corners cross or are too close. Go around the edge of one tile.");
  }

  setup.onclick = () => {
    if (!sample) return setText(status, "Wait for the rover detector to process a frame.");
    const resume = isReplay() && pause();
    stream.stop();
    seed = null;
    clearRun();
    marking = { points: [], cursor: null, drag: null, margin: 0, time: sample.media.id.mediaMs, resume };
    stream.hold();
    // The still image and first held frame must be the same pixels.
    push(sample);
    still.width = work.width;
    still.height = work.height;
    outside.setAttribute("aria-pressed", "false");
    still.getContext("2d").drawImage(work, 0, 0);
    // Start Python while the operator marks the tile.
    void fetch("/api/vision/grid").catch(() => {});
    show("marking", "Marking a floor tile.");
    paintPicker();
    dialog.showModal();
    picker.focus();
    redraw();
  };

  dialog.onclose = () => {
    if (!marking) return;
    const { points, time, resume } = marking;
    const corners = dialog.returnValue === "start" && points.length === 4 ? tileCorners(points) : null;
    marking = null;
    if (corners) {
      seed = { corners, time, tile: $("floorTile").valueAsNumber, focal: $("floorFocal").valueAsNumber * Math.max(still.width, still.height) };
      show("starting", "Finding the tile grid.");
      void stream.start().then(refresh);
    } else {
      stream.stop();
      idle();
    }
    if (resume) play();
  };
  $("floorForm").onsubmit = (event) => {
    event.preventDefault();
    dialog.close("start");
  };
  $("floorCancel").onclick = () => dialog.close("cancel");
  dialog.oncancel = () => { dialog.returnValue = "cancel"; };
  // The station uses F and Escape for fullscreen.
  dialog.onkeydown = (event) => event.stopPropagation();
  undo.onclick = () => {
    marking.points.pop();
    paintPicker();
  };

  // Close-ups can cut off every tile. Leave room to place a corner by
  // extending two visible seams past the image.
  outside.onclick = () => {
    marking.margin = marking.margin ? 0 : 0.6;
    outside.setAttribute("aria-pressed", String(!!marking.margin));
    paintPicker();
  };

  const inside = ([x, y]) => [[x, still.width], [y, still.height]].map(([value, size]) =>
    Math.max(-marking.margin * size, Math.min((1 + marking.margin) * size, value)));
  function pickerPoint(event) {
    const bounds = picker.getBoundingClientRect();
    return inside([(event.clientX - bounds.left) / bounds.width * picker.width - marking.margin * still.width,
      (event.clientY - bounds.top) / bounds.height * picker.height - marking.margin * still.height]);
  }
  picker.onpointerdown = (event) => {
    if (!marking || event.button) return;
    const point = pickerPoint(event), { points } = marking;
    const reach = 16 * picker.width / picker.getBoundingClientRect().width;
    let index = points.findIndex(([x, y]) => Math.hypot(x - point[0], y - point[1]) < reach);
    if (index < 0) {
      if (points.length === 4) return;
      index = points.push(point) - 1;
    }
    marking.drag = index;
    marking.cursor = null;
    picker.setPointerCapture(event.pointerId);
    paintPicker();
  };
  picker.onpointermove = (event) => {
    if (marking?.drag == null) return;
    marking.points[marking.drag] = pickerPoint(event);
    paintPicker();
  };
  picker.onpointerup = picker.onpointercancel = () => { if (marking) marking.drag = null; };
  picker.onkeydown = (event) => {
    if (!marking) return;
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!direction && event.key !== "Enter") return;
    event.preventDefault();
    marking.cursor ??= [still.width / 2, still.height / 2];
    if (direction) {
      const step = event.shiftKey ? 20 : 2;
      marking.cursor = inside(marking.cursor.map((v, i) => v + step * direction[i]));
    } else if (marking.points.length < 4) marking.points.push([...marking.cursor]);
    paintPicker();
  };

  stopButton.onclick = () => {
    const last = sample;
    clear();
    sample = last;
  };

  clearRun();
  idle();
  return {
    onDetections,
    interrupt,
    clear,
    draw,
    // Positions age out even when no new frame arrives.
    refresh() { if (stream.active) refresh(); },
    setVisible(value) { panel.hidden = !value; },
  };
}
