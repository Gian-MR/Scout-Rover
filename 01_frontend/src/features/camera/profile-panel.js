import { $ } from "../../shared/dom.js";
import {
  addReference, createProfileMatcher, describeVehicle, hasUniquePaint, hpiName, losiName, matchRoverPaint, measurements, vehicleProfile, vorzaName,
} from "../../../../vision/rover-tracking/vehicle-profile.js";

const storageKey = "scout-rover.profiles.v1";

// The paint matcher expects a square crop.
export function samplePaint(image, box, size = 64) {
  const crop = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const x = Math.floor((box.x + box.width * (i % size + 0.5) / size) * image.width);
    const y = Math.floor((box.y + box.height * (Math.floor(i / size) + 0.5) / size) * image.height);
    const from = 4 * (Math.min(image.height - 1, y) * image.width + Math.min(image.width - 1, x));
    for (let c = 0; c < 4; c++) crop[4 * i + c] = image.data[from + c];
  }
  return crop;
}

export function bindProfiles(observe, onProfileChange) {
  let active = null, paintMatch = null;
  const panel = $("profilePanel"), summary = $("profileSummary"), message = $("profileMessage");
  const choice = $("profileChoice"), slot = $("profileSlot"), editor = $("profileEditor");
  const add = $("addReference"), remove = $("deleteProfile");
  const eightT = vehicleProfile({
    name: losiName,
    track: 0.3556, rearTrack: 0.3556, wheelbase: 0.3937,
    length: 0.54864, width: 0.41402, height: 0.2032,
    wheelRadius: 0.0635, tireWidth: 0.0635, groundClearance: 0.05842,
  });
  const vorza = vehicleProfile({
    name: vorzaName,
    track: 0.26035, rearTrack: 0.254, wheelbase: 0.3302,
    length: 0.4826, width: 0.3048, height: 0.1778,
    wheelRadius: 0.04445, tireWidth: 0.04064, groundClearance: 0.03556,
  });
  const hpi = vehicleProfile({
    name: hpiName,
    track: 0.2667, rearTrack: 0.2667, wheelbase: 0.3048,
    length: 0.508, width: 0.3302, height: 0.1524,
    wheelRadius: 0.0508, tireWidth: 0.0508, groundClearance: 0.0508,
  });
  const profiles = [eightT, vorza, hpi];
  const matcher = createProfileMatcher();
  let view = null, automatic = null, locked = false, lastFrame = null;
  for (const [key, title] of Object.entries(measurements)) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    Object.assign(input, { type: "number", name: key, step: "any", min: "0" });
    label.append(title, input);
    $("profileFields").append(label);
  }
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(stored)) {
      profiles.forEach((_, i) => {
        // A bad local entry cannot supply dimensions or take the other slots with it.
        try { profiles[i] = stored[i] ? vehicleProfile(stored[i]) : null; } catch { profiles[i] = null; }
      });
      // Preserve saved views and edits when loading the original HPI preset.
      for (const [index, profile] of profiles.entries()) {
        if (profile?.name === "HPI" && (index === 2 || profile.wheelbase === hpi.wheelbase)) {
          profile.name = hpiName;
        }
      }
      if (stored[1] == null && !localStorage.getItem(storageKey + ".vorzaDeleted") &&
          !profiles.some(profile => profile?.name === vorzaName)) profiles[1] = vorza;
      if (stored[2] == null && !localStorage.getItem(storageKey + ".hpiDeleted") &&
          !profiles.some(profile => profile?.name === hpi.name)) profiles[2] = hpi;
    }
  } catch {
    profiles.fill(null);
  }

  function render(frame = null) {
    const auto = choice.value === "auto";
    const index = auto ? automatic ?? paintMatch : choice.value === "generic" ? null : Number(choice.value);
    const profile = locked ? profiles[index] ?? null : null;
    if (active !== profile) {
      active = profile;
      onProfileChange?.(profile);
    }
    const source = !profile ? "generic" : auto ? "automatic" : "manual";
    const label = profile ? profile.name + " · " + source : "Generic";
    if (summary.textContent !== label) summary.textContent = label;
    choice.disabled = !locked;
    const current = profiles[slot.selectedIndex];
    remove.disabled = !current;
    add.disabled = !current || !view || current.views.length >= 8;
    if (frame) observe(frame, "profile", { source, slot: profile ? index : null });
  }

  function resetView() {
    automatic = matcher.reset();
    view = null;
    render();
  }

  let presetLoaded = false;
  function fillEditor(profile) {
    presetLoaded = false;
    for (const field of editor.elements) {
      if (field.name) field.value = profile?.[field.name] ?? "";
    }
  }

  function loadPreset(profile) {
    fillEditor(profile);
    presetLoaded = true;
    message.textContent = "Save to apply the preset to this slot and clear its reference views.";
  }
  $("loadEightT").onclick = () => loadPreset(eightT);
  $("loadVorza").onclick = () => loadPreset(vorza);
  $("loadHpi").onclick = () => loadPreset(hpi);

  function showSlot() {
    const profile = profiles[slot.selectedIndex];
    fillEditor(profile);
    message.textContent = profile
      ? `${profile.views.length} of 8 views saved. Use full views from different angles.`
      : "Save a profile before adding views. Only measurements and visual features stay in this browser.";
    render();
  }

  function refresh(index) {
    const selected = choice.value;
    paintMatch = null;
    slot.replaceChildren();
    choice.replaceChildren(new Option("Automatic", "auto"), new Option("Generic", "generic"));
    profiles.forEach((profile, i) => {
      slot.add(new Option((i + 1) + " · " + (profile?.name ?? "Empty"), i));
      if (profile) choice.add(new Option(profile.name, i));
    });
    choice.value = selected;
    if (!choice.value) choice.value = "auto";
    slot.selectedIndex = index;
    automatic = matcher.reset();
    showSlot();
  }

  function save(profile) {
    const index = slot.selectedIndex;
    profiles[index] = profile;
    refresh(index);
    try {
      localStorage.setItem(storageKey, JSON.stringify(profiles));
      if (index === 2 && !profile) localStorage.setItem(storageKey + ".hpiDeleted", "1");
      if (index === 1 && !profile) localStorage.setItem(storageKey + ".vorzaDeleted", "1");
    } catch {
      message.textContent += " Storage unavailable. Changes apply only to this tab.";
    }
  }

  editor.onsubmit = (event) => {
    event.preventDefault();
    try {
      save(vehicleProfile({ ...Object.fromEntries(new FormData(editor)), views: presetLoaded ? [] : profiles[slot.selectedIndex]?.views }));
    } catch (error) { message.textContent = error.message; }
  };
  add.onclick = () => {
    try {
      save(addReference(profiles[slot.selectedIndex], view));
    } catch (error) { message.textContent = error.message; }
  };
  remove.onclick = () => save(null);
  choice.onchange = () => {
    automatic = matcher.reset();
    render(lastFrame);
  };
  slot.onchange = showSlot;
  refresh(0);

  let nextAttempt = 0;
  function identify(frame, box) {
    if (!locked || !frame || !box || Math.min(box.width * frame.width, box.height * frame.height) < 32) return;
    nextAttempt = performance.now() + 400;
    const crop = document.createElement("canvas");
    crop.width = crop.height = 64;
    const ctx = crop.getContext("2d");
    ctx.drawImage(frame.drawable, box.x * frame.width, box.y * frame.height,
      box.width * frame.width, box.height * frame.height, 0, 0, 64, 64);
    paintMatch = matchRoverPaint(profiles, ctx.getImageData(0, 0, 64, 64).data);
    if (paintMatch !== null) render(frame);
  }

  return {
    // Paint evidence for following a car, independent of the profile on display.
    paint: {
      match(image, box) {
        return matchRoverPaint(profiles, samplePaint(image, box));
      },
      isUnique: (index) => hasUniquePaint(profiles, index),
    },
    release() {
      locked = false;
      paintMatch = null;
      // A direct switch can go confirmed → confirmed without losing lock.
      choice.value = "auto";
      resetView();
    },
    changeSource(source) {
      panel.hidden = source === "demo";
    },
    // paint is the profile matched by most views of this car while it was followed.
    track(state, frame, box, paint = null) {
      lastFrame = frame;
      const confirmed = state === "confirmed";
      if (locked === confirmed) {
        if (confirmed && paint !== null) {
          if (paint !== paintMatch && automatic === null) {
            paintMatch = paint;
            render(frame);
          }
          return;
        }
        if (confirmed && !active && choice.value === "auto" && !frame?.still && performance.now() >= nextAttempt) {
          identify(frame, box);
        }
        return;
      }
      paintMatch = null;
      locked = confirmed;
      choice.value = "auto";
      resetView();
      if (confirmed && paint !== null) {
        paintMatch = paint;
        render(frame);
      } else if (confirmed) identify(frame, box);
    },
    resetView,
    silhouette(frame, box, image, mask) {
      if (!locked) return;
      view = image ? describeVehicle(image, mask, box) : null;
      automatic = choice.value === "auto" ? matcher.update(profiles, view) : null;
      if (automatic !== null) paintMatch = null;
      render(frame);
    },
  };
}
