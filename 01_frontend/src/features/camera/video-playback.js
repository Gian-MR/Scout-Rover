import { $ } from "../../shared/dom.js";

function timestamp(seconds) {
  const ticks = Math.round(seconds * 100);
  const minutes = Math.floor(ticks / 6000);
  return minutes + ":" + ((ticks % 6000) / 100).toFixed(2).padStart(5, "0");
}

// Keep the union of observed losses across passes. A seek interrupts a run
// without labeling the skipped portion of the video as a failure.
function createIntervals(kind) {
  const ranges = [];
  let lastMissing = null;
  let dismissed = false;
  function interrupt() {
    lastMissing = null;
    dismissed = false;
  }
  function remove(range) {
    const index = ranges.indexOf(range);
    if (index < 0) return;
    if (lastMissing !== null && lastMissing >= range.start && lastMissing <= range.end) {
      // Don't recreate a deleted mark on the next sample of the same loss.
      dismissed = true;
      lastMissing = null;
    }
    ranges.splice(index, 1);
  }
  return {
    ranges,
    interrupt,
    remove,
    clear() {
      if (lastMissing !== null) dismissed = true;
      lastMissing = null;
      ranges.length = 0;
    },
    observe(missing, time) {
      if (dismissed && missing) return false;
      dismissed = false;
      if (time == null) return false;
      const start = lastMissing === null || lastMissing > time ? time : lastMissing;
      lastMissing = missing ? time : null;
      if (!missing && start === time) return false;
      let i = 0;
      while (i < ranges.length && ranges[i].end < start) i++;
      const range = ranges[i];
      if (!range || range.start > time) {
        ranges.splice(i, 0, { kind, start, end: time });
      } else {
        if (range.start <= start && range.end >= time) return false;
        range.start = Math.min(range.start, start);
        range.end = Math.max(range.end, time);
        while (ranges[i + 1]?.start <= range.end) {
          range.end = Math.max(range.end, ranges[i + 1].end);
          ranges.splice(i + 1, 1);
        }
      }
      return true;
    },
  };
}

export function createTrackingGaps() {
  const rover = createIntervals("rover");
  const skeleton = createIntervals("skeleton");
  function interrupt() {
    rover.interrupt();
    skeleton.interrupt();
  }
  return {
    get ranges() {
      return [...rover.ranges, ...skeleton.ranges].sort((a, b) => a.start - b.start);
    },
    interrupt,
    remove(range) {
      if (range) (range.kind === "skeleton" ? skeleton : rover).remove(range);
    },
    clear() {
      rover.clear();
      skeleton.clear();
    },
    observe(state, time, hasSkeleton = null) {
      const lost = state === "recovering" || state === "lost";
      if (!lost && state !== "confirmed") {
        interrupt();
        return false;
      }
      const roverChanged = rover.observe(lost, time);
      // A disabled skeleton or a missing rover can't produce a skeleton gap.
      const skeletonChanged = skeleton.observe(!lost && hasSkeleton === false, time);
      return roverChanged || skeletonChanged;
    },
  };
}

export function bindVideoPlayback(video) {
  const button = $("togglePlayback");
  const timeline = $("videoTimeline");
  const time = $("videoTime");
  const markers = $("trackingGaps");
  const controls = $("gapControls");
  const list = $("gapList");
  const remove = $("removeGap");
  const history = new WeakMap();
  let gaps = null;
  let selected = null;
  let animation;

  function renderGaps() {
    const ranges = !timeline.disabled && gaps ? gaps.ranges : [];
    controls.hidden = !ranges.length;
    if (!ranges.includes(selected)) selected = null;
    remove.disabled = !selected;
    list.dataset.kind = selected?.kind ?? "";
    if (markers.childElementCount !== ranges.length) {
      markers.replaceChildren();
      list.replaceChildren(new Option(`Tracking gaps (${ranges.length})`, ""));
      ranges.forEach((_, i) => {
        const marker = document.createElement("button");
        marker.type = "button";
        marker.onclick = () => selectGap(gaps.ranges[i]);
        markers.append(marker);
        list.add(new Option("", String(i)));
      });
    }
    list.selectedIndex = ranges.indexOf(selected) + 1;
    ranges.forEach(({ kind, start, end }, i) => {
      const marker = markers.children[i];
      marker.dataset.kind = kind;
      marker.setAttribute("aria-current", String(ranges[i] === selected));
      const name = kind === "skeleton" ? "Skeleton" : "Rover";
      const label = name + " · " + timestamp(start) + (end > start ? " – " + timestamp(end) : "");
      if (list.options[i + 1].text !== label) {
        list.options[i + 1].text = label;
        marker.title = label;
        marker.setAttribute("aria-label", "Jump to tracking gap " + label);
      }
      marker.style.left = 100 * start / video.duration + "%";
      marker.style.width = 100 * (end - start) / video.duration + "%";
    });
  }

  function position() {
    const current = timestamp(video.currentTime);
    const duration = timeline.disabled ? "--:--.--" : timestamp(video.duration);
    timeline.value = String(video.currentTime);
    timeline.setAttribute("aria-valuetext", current + " of " + duration);
    time.textContent = current + " / " + duration;
    if (!video.paused && !video.ended && !video.error && !button.disabled) {
      animation = requestAnimationFrame(position);
    }
  }

  function sync() {
    cancelAnimationFrame(animation);
    const playing = !video.paused && !video.ended && !video.error;
    button.disabled = !video.src || !!video.error || video.readyState < 1;
    button.classList.toggle("playing", playing);
    button.title = playing ? "Pause video" : "Play video";
    button.setAttribute("aria-label", button.title);
    timeline.disabled = button.disabled || !Number.isFinite(video.duration) || video.duration <= 0;
    timeline.max = timeline.disabled ? "0" : String(video.duration);
    renderGaps();
    position();
  }

  button.onclick = () => {
    if (video.paused) void video.play().catch(sync);
    else video.pause();
  };
  function seek(seconds) {
    if (!Number.isFinite(video.duration) || video.duration <= 0) return;
    // Hold the selected frame even if the user started seeking during playback.
    video.pause();
    video.currentTime = Math.min(seconds, Math.max(0, video.duration - 0.001));
    sync();
  }
  function selectGap(range) {
    selected = range;
    if (range) seek(range.start);
    else renderGaps();
  }
  timeline.oninput = () => {
    selected = null;
    seek(timeline.valueAsNumber);
  };
  list.onchange = () => {
    selectGap(list.value === "" ? null : gaps.ranges[Number(list.value)]);
  };
  remove.onclick = () => {
    gaps.remove(selected);
    selectGap(null);
    (controls.hidden ? timeline : list).focus({ preventScroll: true });
  };
  $("clearGaps").onclick = () => {
    gaps.clear();
    selectGap(null);
    timeline.focus({ preventScroll: true });
  };
  video.addEventListener("play", () => { selected = null; });
  video.addEventListener("seeking", () => gaps?.interrupt());
  for (const event of ["loadedmetadata", "durationchange", "play", "pause", "seeked", "ended", "error", "emptied"]) {
    video.addEventListener(event, sync);
  }
  sync();
  return {
    setClip(file) {
      gaps?.interrupt();
      if (file && !history.has(file)) history.set(file, createTrackingGaps());
      gaps = file ? history.get(file) : null;
      sync();
    },
    observe(state, sampledAt, hasSkeleton) {
      if (video.seeking || !gaps) return;
      if (gaps.observe(state, sampledAt == null ? null : sampledAt / 1000, hasSkeleton)) renderGaps();
    },
  };
}
