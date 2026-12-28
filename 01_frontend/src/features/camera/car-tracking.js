import { motionPrompt } from "./rover-mask.js";
import { containsPoint, createRoverAssociation } from "../../../../vision/rover-tracking/rover-association.js";
import { createRoverOverlaySmoother } from "../../../../vision/rover-tracking/rover-overlay.js";
import { createReplaySelection } from "../../../../vision/rover-tracking/replay-selection.js";
import { createRoverMotion, motionBetween, projectBox, trackWheelPoints } from "../../../../vision/rover-tracking/rover-motion.js";
import { createWheelEstimator, fitWheelGeometry } from "../../../../vision/rover-tracking/rover-wheels.js";
import { agreeStillFront, alignHeading, createHeadingTracker, createWingDetector } from "../../../../vision/rover-tracking/rover-heading.js";

const sampleInterval = 250;
const coreMLSampleInterval = 0;
const maxFrameAge = 1000;
const maxSampleWidth = 640;
const motionEdge = 288;

export function createCarTracking(onChange, {
  loadDetector, mask, redraw, observe, onSelectionChange, clock = performance, isReplay = () => false,
}) {
  const association = createRoverAssociation();
  const frame = document.createElement("canvas");
  const context = frame.getContext("2d");
  let activeProfile = null;
  const estimateWheels = createWheelEstimator();
  const detectWing = createWingDetector();
  const headingTracker = createHeadingTracker();
  const smoother = createRoverOverlaySmoother();
  const motion = createRoverMotion();
  const thumbnail = document.createElement("canvas");
  const pixels = thumbnail.getContext("2d", { willReadFrequently: true });
  let overlayPosition = null;
  let overlay = null;
  let overlayAt = null;
  let wheelOverlay = null;
  let skeletonEnabled = true;
  let stillFrame = null;
  let detector = null;
  let loadingDetector = null;
  let generation = 0;
  let inFlight = null;
  let pending = null;
  let measured = null;
  let maskReference = null;
  let state = "waiting";
  let lastFrameAt = null;
  let lastSampleAt = -Infinity;
  let lastSampleKey = null;
  const sampleKey = (media) => media?.id ?? media?.key;
  let displayed = association.observation;
  let selection = null;
  let restoring = false;

  function show(nextState, observation = association.observation, sampledAt = null) {
    if (state === nextState && displayed === observation) return;
    state = nextState;
    displayed = observation;
    onChange(state, observation, sampledAt, skeletonEnabled ? overlay?.wheels?.length === 4 : null);
  }

  function reset({ keepSelection = false } = {}) {
    if (!keepSelection) selection = null;
    restoring = selection !== null;
    generation++;
    pending = measured = maskReference = null;
    inFlight?.abort();
    lastFrameAt = null;
    lastSampleAt = -Infinity;
    lastSampleKey = null;
    association.reset();
    headingTracker.reset();
    motion.reset();
    overlayPosition = null;
    stillFrame = wheelOverlay = overlay = overlayAt = null;
    smoother?.reset();
    show("waiting");
  }

  function expire(now) {
    const observation = association.expire(now);
    if (headingTracker.expire(now) && overlay) overlay.heading = null;
    if (!observation.box && !observation.candidates.length) wheelOverlay = null;
    if (observation !== displayed) {
      headingTracker.reset();
      overlay = overlayAt = null;
      smoother?.reset();
      show(observation.state, observation, now);
    }
  }

  function stillFront(box, points) {
    const fits = [];
    const retry = document.createElement("canvas");
    for (const width of [320, 512, 1024]) {
      const height = Math.round(width * stillFrame.height / stillFrame.width);
      if (width >= stillFrame.width || height > 2048 || height < 1) continue;
      retry.width = width;
      retry.height = height;
      retry.getContext("2d").drawImage(stillFrame.drawable, 0, 0, width, height);
      const retryPoints = estimateWheels(retry, box);
      if (retryPoints) fits.push({ points: retryPoints, front: detectWing(retry, box, retryPoints) });
    }
    return agreeStillFront(points, fits, frame);
  }

  function estimateSkeleton(box, sample = null) {
    const points = estimateWheels(frame, box);
    let measured = points ? detectWing(frame, box, points) : null;
    if (stillFrame && points && measured === null) measured = stillFront(box, points);
    // A fresh four-wheel fit supported by a wing takes priority, especially
    // as the full car comes back into view after a clipped observation.
    if (sample && measured === null) {
      const reference = wheelOverlay?.reference;
      const tracked = trackWheelPoints(reference, sample, box, points);
      if (tracked) return { box, points: tracked, measured: null, reference };
    }
    return {
      box, points, measured,
      reference: points && sample ? { points, position: sample.position, time: sample.time } : null,
    };
  }

  function updateOverlay(observation, position = overlayPosition, sampledAt = null) {
    const shift = motionBetween(overlayPosition, position);
    overlayPosition = position;
    overlayAt = sampledAt;
    const points = fitWheelGeometry(wheelOverlay?.points ?? null, frame,
      observation.state === "confirmed" ? activeProfile : null);
    const heading = headingTracker.update(points, frame, wheelOverlay?.measured ?? null,
      observation.box && !stillFrame ? sampledAt : null);
    overlay = smoother.update(observation, points, shift);
    overlay.heading = alignHeading(heading, points, overlay.wheels, frame);
    show(observation.state, observation, sampledAt);
    return { heading, points };
  }

  function currentOverlay() {
    const base = overlay ?? { observation: association.observation, wheels: wheelOverlay?.points ?? null };
    const { observation, wheels } = base;
    const shift = motionBetween(overlayPosition, motion.position);
    if (!observation.box || !shift) return base;
    const move = (point) => ({ ...point, x: point.x + shift.x, y: point.y + shift.y });
    return {
      heading: base.heading,
      observation: { ...observation, box: projectBox(observation.box, shift, true) },
      wheels: wheels?.map(move),
    };
  }

  function measureMotion(media, now) {
    const box = currentOverlay().observation.box;
    const scale = Math.min(1, motionEdge / Math.max(media.width, media.height));
    const width = Math.max(1, Math.round(media.width * scale));
    const height = Math.max(1, Math.round(media.height * scale));
    if (thumbnail.width !== width) thumbnail.width = width;
    if (thumbnail.height !== height) thumbnail.height = height;
    let image;
    try {
      pixels.drawImage(media.drawable, 0, 0, width, height);
      image = pixels.getImageData(0, 0, width, height);
    } catch {
      // A source can become unreadable between video callbacks. The detector
      // still runs independently, without reusing the previous motion history.
      motion.reset();
      return null;
    }
    const sample = motion.capture(image, box, now);
    if (box) redraw();
    return sample;
  }

  function changeSelection(now) {
    onSelectionChange?.();
    // A pending search still describes the same feed and can update a new lock.
    // Discard work carrying the previous lock's mask or motion history.
    if (state === "confirmed" || state === "recovering") generation++;
    measured = maskReference = null;
    motion.reset();
    overlayPosition = null;
    smoother.reset();
    headingTracker.reset();
    mask.clear();
    updateOverlay(association.observation, null, now);
  }

  function bestCandidate(candidates) {
    return candidates.reduce((best, candidate) =>
      !best || (candidate.confidence ?? 0) > (best.confidence ?? 0) ? candidate : best, null);
  }

  function sampleMask(media, box, now) {
    if (!mask.canSample(now)) return;
    const wheels = wheelOverlay?.box === box ? wheelOverlay.points : estimateWheels(frame, box);
    void mask.sample(media, box, now, wheels);
  }

  function prepareDetector() {
    loadingDetector ??= loadDetector().then((loaded) => {
      detector = loaded;
    }).finally(() => {
      loadingDetector = null;
    });
    return loadingDetector;
  }

  const tracker = {
    reset,
    expire,
    get profileName() { return activeProfile?.name; },
    setProfile(profile) {
      activeProfile = profile;
      smoother.reset();
      maskReference = null;
      if (overlay && wheelOverlay && displayed === association.observation) {
        // Replay the last sample. It's the same evidence, not a new observation.
        updateOverlay(association.observation, overlayPosition, overlayAt);
      }
    },
    setSkeleton(enabled) {
      skeletonEnabled = enabled;
      maskReference = null;
      const observation = association.observation;
      const box = observation.box ?? bestCandidate(observation.candidates);
      wheelOverlay = enabled && stillFrame && box ? estimateSkeleton(box) : null;
      smoother.reset();
      updateOverlay(observation);
    },
    sampleStillMask() {
      const { box } = association.observation;
      if (stillFrame && box) sampleMask(stillFrame, box, clock.now());
    },
    preload() {
      // The first sample can retry and report a failure if preloading fails.
      if (!detector) void prepareDetector().catch(() => {});
    },
    get backend() { return detector?.backend; },
    get restoring() { return restoring; },
    get position() { return motion.position; },
    get overlay() {
      return currentOverlay();
    },
    select(point, now, still) {
      if (!still) expire(now);
      const { observation } = currentOverlay();
      if (observation.box && containsPoint(observation.box, point)) {
        selection = null;
        restoring = false;
        association.deselect();
        changeSelection(now);
        return true;
      }
      const hits = observation.candidates
        .map((box, index) => containsPoint(box, point) ? index : -1)
        .filter((index) => index >= 0);
      if (hits.length === 0) return false;
      if (hits.length === 1 && association.select(hits[0])) {
        const selected = association.observation.box;
        restoring = false;
        selection = isReplay() && !still
          ? createReplaySelection(context.getImageData(0, 0, frame.width, frame.height), selected, now)
          : null;
        if (skeletonEnabled && wheelOverlay?.box !== selected) {
          // An in-flight video sample may already have replaced the displayed detection's pixels.
          wheelOverlay = still || !inFlight ? estimateSkeleton(selected) : null;
        }
        changeSelection(now);
        if (stillFrame) sampleMask(stillFrame, selected, now);
      }
      return true;
    },
    async sample(getFrame, now, still = false) {
      lastFrameAt = now;
      if (still && sampleKey(getFrame()) === lastSampleKey) return;
      if (!still) expire(now);
      const interval = detector?.backend === "Core ML" ? coreMLSampleInterval : sampleInterval;
      const detect = !inFlight && state !== "unavailable" && (still || now - lastSampleAt >= interval);
      // Follow the visible car between model updates. During recovery we only
      // need a thumbnail for frames that will actually have detections.
      const track = state === "confirmed" || (detect && (state === "recovering" || restoring));
      const videoFrame = !still && track ? getFrame() : null;
      if (videoFrame && sampleKey(videoFrame) !== measured?.key) {
        const time = isReplay() && videoFrame.id ? videoFrame.id.mediaMs : now;
        measured = { key: sampleKey(videoFrame), sample: measureMotion(videoFrame, time) };
      }
      const sample = videoFrame && measured?.sample;
      if (inFlight) {
        // Retain a reader, never a queue of large canvases. Read the newest
        // pixels and their time together when the detector becomes free.
        pending = { getFrame, still };
      }
      if (!detect) return;
      const sampledGeneration = generation;
      inFlight = new AbortController();
      try {
        if (!detector) {
          show("loading");
          await prepareDetector();
        }
        const media = videoFrame ?? getFrame();
        const sampledAt = isReplay() && media?.id ? media.id.mediaMs : clock.now();
        if (
          generation !== sampledGeneration || !media || media.still !== still ||
          (!still && sampledAt - lastFrameAt > maxFrameAge) || lastSampleKey === sampleKey(media)
        ) return;

        const scale = Math.min(1, maxSampleWidth / media.width);
        const width = Math.max(1, Math.round(media.width * scale));
        const height = Math.max(1, Math.round(media.height * scale));
        if (frame.width !== width || frame.height !== height) {
          frame.width = width;
          frame.height = height;
        }
        let maskFrame = null;
        // A motion prompt and the current detection must use the same pixels.
        // If the last measurement is unreliable, wait for this frame's box.
        if (videoFrame && mask.canCapture) {
          const snapshot = document.createElement("canvas");
          const maskScale = Math.min(1, 1280 / Math.max(media.width, media.height));
          snapshot.width = Math.max(1, Math.round(media.width * maskScale));
          snapshot.height = Math.max(1, Math.round(media.height * maskScale));
          snapshot.getContext("2d").drawImage(media.drawable, 0, 0, snapshot.width, snapshot.height);
          maskFrame = {
            ...media, drawable: snapshot, width: snapshot.width, height: snapshot.height, position: sample?.position,
          };
        }
        context.drawImage(maskFrame?.drawable ?? media.drawable, 0, 0, width, height);
        if (maskFrame && state === "confirmed" && mask.canSample(sampledAt)) {
          const prompt = motionPrompt(maskReference, maskFrame, sampledAt);
          if (prompt) {
            maskFrame.projected = true;
            maskFrame.roverOverlay = {
              observation: { state: "confirmed", box: prompt.box, candidates: [] },
              wheels: prompt.wheels, heading: maskReference.heading,
            };
            void mask.sample(maskFrame, prompt.box, sampledAt, prompt.wheels);
          }
        }
        lastSampleAt = sampledAt;
        lastSampleKey = sampleKey(media);
        const evidence = motion.evidence(sample);
        const { box: locked, candidates } = association.observation;
        // Only use a recorded position close to the destination time.
        const preview = state === "searching" && candidates.length === 1 ? candidates[0] : null;
        const focus = restoring ? selection.nearby(sampledAt)?.box :
          still ? null : locked ? evidence.tracked ?? locked : preview;
        const boxes = await detector.detect(frame, inFlight.signal, focus, still);
        if (generation !== sampledGeneration) return;
        if (!still) association.expire(clock.now());
        const previous = association.observation;
        let observation = association.update(boxes, sampledAt, evidence);
        if (observation === previous) return;
        if (restoring && sample) {
          const match = selection.match(sample.position.image, observation.candidates, sampledAt);
          if (match && association.select(observation.candidates.indexOf(match))) {
            restoring = false;
            observation = association.observation;
          }
        }
        const detected = observation.box && boxes.includes(observation.box);
        if (sample && detected) {
          motion.confirm(sample, observation.box);
          selection?.remember(sample.position.image, observation.box, sampledAt);
        }
        if (observation.state === "lost") {
          measured = null;
          motion.reset();
        }
        stillFrame = still ? media : null;
        const box = observation.box ?? (observation.state === "recovering" ? null : bestCandidate(observation.candidates));
        wheelOverlay = skeletonEnabled && box ? estimateSkeleton(box, detected ? sample : null) : null;
        const { heading, points } = updateOverlay(observation, sample?.position ?? null, sampledAt);
        observe?.(media, "tracking", {
          model: "rc-car-yolo26n-mae148-v5", backend: detector.backend,
          state: observation.state, measured: !!detected, confidence: observation.box?.confidence ?? null,
          headingSource: heading?.source ?? null, candidates: observation.candidates.length,
        }, { ...observation, wheels: points, heading });
        maskReference = maskFrame && detected ? {
          id: media.id, position: sample?.position, time: sampledAt, box: observation.box,
          wheels: points, heading,
        } : null;
        if (maskFrame && detected && !maskFrame.projected) {
          maskFrame.roverOverlay = { observation, wheels: points, heading };
          sampleMask(maskFrame, observation.box, sampledAt);
        }
      } catch {
        if (generation === sampledGeneration) {
          detector = null;
          association.reset();
          headingTracker.reset();
          motion.reset();
          wheelOverlay = null;
          overlay = overlayAt = null;
          smoother?.reset();
          show("unavailable");
        }
      } finally {
        inFlight = null;
        const next = pending;
        pending = null;
        if (next) void tracker.sample(next.getFrame, clock.now(), next.still);
      }
    },
  };
  return tracker;
}
