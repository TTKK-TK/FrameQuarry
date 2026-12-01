import { frameSignature, signatureDistance } from './analysis.mjs';

const targetInterval = 0.2;
const maxSamples = 640;
const operationTimeout = 15_000;
const analysisTimeout = 180_000;

export function throwIfCancelled(signal) {
  if (signal?.aborted) throw new DOMException('Video analysis cancelled.', 'AbortError');
}

function mediaError(video) {
  switch (video.error?.code) {
    case 2: return new Error('The video could not be read. Try a local copy of the file.');
    case 3: return new Error('The browser could not decode this video. Try an H.264 MP4 or a VP8/VP9 WebM.');
    case 4: return new Error('This video format or codec is unsupported. Try an H.264 MP4 or a VP8/VP9 WebM.');
    default: return new Error('Could not load the video.');
  }
}

// Install listeners before a seek/load. Some short, cached clips satisfy the
// condition synchronously, while others send several media events before ready.
function waitForMedia(video, events, ready, begin, signal, deadline, label) {
  throwIfCancelled(signal);
  const remaining = deadline - performance.now();
  if (remaining <= 0) throw new Error('Analysis timed out. Try a shorter clip.');

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Timed out ' + label + '. Try a shorter clip or a different encoding.')),
      Math.min(operationTimeout, remaining));
    function finish(error) {
      clearTimeout(timer);
      for (const event of events) video.removeEventListener(event, check);
      video.removeEventListener('error', fail);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    }
    function check() {
      if (video.error) fail();
      else if (ready()) finish();
    }
    function fail() { finish(mediaError(video)); }
    function abort() { finish(new DOMException('Video analysis cancelled.', 'AbortError')); }
    for (const event of events) video.addEventListener(event, check);
    video.addEventListener('error', fail);
    signal?.addEventListener('abort', abort, { once: true });
    try {
      begin();
      check();
    } catch (error) {
      finish(error);
    }
  });
}

function finiteDuration(value) {
  return Number.isFinite(value) && value > 0;
}

async function readDuration(video, signal, deadline) {
  if (finiteDuration(video.duration)) return video.duration;
  // Some MediaRecorder WebM files omit a duration header. Seeking past EOF can
  // make the browser resolve the true duration; a reported probe time is not EOF.
  const probeTime = 1e10;
  function reachedEnd() {
    return finiteDuration(video.duration) ||
      (!video.seeking && video.currentTime > 0 && video.currentTime < probeTime - 1);
  }
  await waitForMedia(video, ['durationchange', 'seeked', 'timeupdate', 'loadeddata'], reachedEnd,
    () => { video.currentTime = probeTime; }, signal, deadline, 'finding the length of this video');
  return finiteDuration(video.duration) ? video.duration : video.currentTime;
}

async function seek(video, time, signal, deadline) {
  const atTime = () => Math.abs(video.currentTime - time) < 0.001;
  const ready = () => !video.seeking && video.readyState >= 2 && atTime();
  await waitForMedia(video, ['seeked', 'loadeddata', 'canplay', 'timeupdate'], ready,
    () => { if (!atTime() || video.seeking) video.currentTime = time; },
    signal, deadline, 'seeking to ' + time.toFixed(2) + ' s');
}

/** Open a detached, downscaled frame reader. Await readAt() calls sequentially and close when done. */
export async function openFrameReader(url, { signal } = {}) {
  throwIfCancelled(signal);
  if (typeof url !== 'string' || !url.trim()) throw new TypeError('A video URL is required.');
  const video = document.createElement('video');
  const canvas = document.createElement('canvas');
  const deadline = performance.now() + analysisTimeout;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    video.pause();
    video.removeAttribute('src');
    video.load();
    canvas.width = canvas.height = 0;
  }
  try {
    video.playsInline = true;
    video.muted = true;
    video.preload = 'auto';
    video.crossOrigin = 'anonymous';
    await waitForMedia(video, ['loadedmetadata', 'loadeddata'], () => video.readyState >= 1,
      () => { video.src = url; video.load(); }, signal, deadline, 'reading video metadata');
    const { videoWidth: width, videoHeight: height } = video;
    if (!width || !height) throw new Error('This file does not contain a readable video track.');
    const duration = await readDuration(video, signal, deadline);
    const scale = Math.min(1, 224 / width, 144 / height);
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!context) throw new Error('This browser could not create a video analysis canvas.');
    async function readAt(time, { thumbnail = false } = {}) {
      if (closed) throw new Error('The frame reader is closed.');
      if (!Number.isFinite(time) || time < 0 || time >= duration) throw new RangeError('Frame time outside video.');
      await seek(video, time, signal, deadline);
      throwIfCancelled(signal);
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      const signature = frameSignature(data, canvas.width, canvas.height);
      return thumbnail ? { signature, thumbnail: canvas.toDataURL('image/jpeg', 0.7) } : { signature };
    }
    return { duration, width, height, readAt, close };
  } catch (error) {
    close();
    throw error;
  }
}

/**
 * Analyze a browser-readable URL entirely on-device. The caller owns and
 * revokes any blob URL it supplies. onProgress receives a fraction from 0 to 1.
 * Timestamps are sample positions in seconds; the player is never touched.
 */
export async function analyzeVideo(url, { signal, onProgress } = {}) {
  throwIfCancelled(signal);
  onProgress?.(0);
  const reader = await openFrameReader(url, { signal });
  try {
    const { duration, width, height } = reader;
    const count = Math.max(1, Math.min(maxSamples, Math.ceil(duration / targetInterval - 1e-9)));
    const interval = Math.max(targetInterval, duration / count);
    const samples = [];
    let previous;
    for (let i = 0; i < count; i++) {
      const time = i * interval;
      const { signature, thumbnail } = await reader.readAt(time, { thumbnail: true });
      samples.push({ time, signature, thumbnail, change: previous ? signatureDistance(previous, signature) : 0 });
      previous = signature;
      onProgress?.((i + 1) / count);
      throwIfCancelled(signal);
    }
    return { duration, width, height, samples, interval };
  } finally {
    reader.close();
  }
}
