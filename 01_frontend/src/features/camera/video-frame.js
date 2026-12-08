export function readVideoFrame(video) {
  if (video.readyState < 2 || video.seeking || !video.videoWidth || !video.videoHeight) return null;
  return {
    drawable: video,
    width: video.videoWidth,
    height: video.videoHeight,
    key: video.currentTime,
    still: false,
  };
}

export function frameFit(frame, w, h) {
  if (!frame?.width || !frame.height) return null;
  const scale = Math.min(w / frame.width, h / frame.height);
  const width = frame.width * scale;
  const height = frame.height * scale;
  return { left: (w - width) / 2, top: (h - height) / 2, width, height };
}
