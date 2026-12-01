import { signatureDistance } from './analysis.mjs';
import { openFrameReader, throwIfCancelled } from './video.mjs';

const maxProbeSteps = 9;
const maxBracket = 2; // A large unsampled gap can hide several different shots.
const minimumContrast = 0.06;
const boundaryEpsilon = 1e-6;

// A single high-distance frame may be a flash or motion. Only refine a bracket
// whose immediate outer samples still look like their respective shot.
function candidateWindow(samples, index, precision) {
  if (index < 2 || index + 1 >= samples.length) return;
  const before = samples[index - 1];
  const after = samples[index];
  const gap = after.time - before.time;
  if (gap <= precision || gap > maxBracket) return;
  if (before.time - samples[index - 2].time > maxBracket || samples[index + 1].time - after.time > maxBracket) return;
  const contrast = signatureDistance(before.signature, after.signature);
  if (contrast < minimumContrast ||
      signatureDistance(samples[index - 2].signature, before.signature) > contrast * 0.5 ||
      signatureDistance(after.signature, samples[index + 1].signature) > contrast * 0.5) return;
  return { before, after, contrast };
}

async function narrow(window, precision, signatureAt, signal) {
  const { before, after, contrast } = window;
  let lo = before.time, hi = after.time;
  const original = hi;
  // Check the actual decoder matches both coarse samples before moving the cut.
  // This also protects callers who accidentally reopen an unrelated same-length clip.
  const left = await signatureAt(lo);
  throwIfCancelled(signal);
  const right = await signatureAt(hi);
  throwIfCancelled(signal);
  if (signatureDistance(left, before.signature) > contrast * 0.25 ||
      signatureDistance(right, after.signature) > contrast * 0.25) return original;
  for (let step = 0; step < maxProbeSteps && hi - lo > precision; step++) {
    const mid = (lo + hi) / 2;
    const signature = await signatureAt(mid);
    throwIfCancelled(signal);
    const toLeft = signatureDistance(left, signature);
    const toRight = signatureDistance(right, signature);
    // A third scene, blend, or near-tie does not support a binary hard cut.
    if (Math.min(toLeft, toRight) > contrast * 0.6 || Math.abs(toLeft - toRight) < contrast * 0.12) return original;
    if (toLeft < toRight) lo = mid;
    else hi = mid;
  }
  return hi; // earliest probed point on the new side
}

/**
 * Decoder-independent entry point. signatureAt(time) returns a fresh descriptor
 * for the requested source position. Manual off-grid cuts remain untouched.
 */
export async function refineFromSignatures({ samples, cuts, duration, signal, onProgress, precision = 1 / 48 }, signatureAt) {
  throwIfCancelled(signal);
  if (!Number.isFinite(duration) || duration < 0 || !Number.isFinite(precision) || precision <= 0) {
    throw new RangeError('Expected a nonnegative duration and a positive precision in seconds.');
  }
  if (!Array.isArray(samples) || !Array.isArray(cuts) || typeof signatureAt !== 'function') {
    throw new TypeError('Refinement requires sampled frames, cut times, and a frame reader.');
  }
  let last = -1;
  for (const sample of samples) {
    if (!Number.isFinite(sample?.time) || sample.time < 0 || sample.time > duration || sample.time <= last) {
      throw new RangeError('Sample timestamps must be increasing and within the clip.');
    }
    if (signatureDistance(sample.signature, sample.signature) !== 0) throw new TypeError('Invalid sample signature.');
    last = sample.time;
  }
  last = 0;
  for (const cut of cuts) {
    if (!Number.isFinite(cut) || cut <= last || cut >= duration) throw new RangeError('Expected increasing interior cut times.');
    last = cut;
  }
  onProgress?.(0);
  const result = [];
  let sampleIndex = 0;
  for (const [index, cut] of cuts.entries()) {
    throwIfCancelled(signal);
    while (sampleIndex < samples.length && samples[sampleIndex].time < cut - boundaryEpsilon) sampleIndex++;
    let refined = cut;
    if (sampleIndex < samples.length && Math.abs(samples[sampleIndex].time - cut) <= boundaryEpsilon) {
      const window = candidateWindow(samples, sampleIndex, precision);
      if (window) {
        const time = await narrow(window, precision, signatureAt, signal);
        if (time - (result.at(-1) ?? 0) >= 0.001) refined = time;
      }
    }
    result.push(refined);
    onProgress?.((index + 1) / cuts.length);
  }
  if (!cuts.length) onProgress?.(1);
  throwIfCancelled(signal);
  return result;
}

/** Refine supported sampled cuts using a dedicated browser decoder, without changing the player. */
export async function refineCutTimes(url, options = {}) {
  if (typeof url !== 'string' || !url.trim()) throw new TypeError('A video URL is required.');
  let reader;
  try {
    return await refineFromSignatures(options, async time => {
      if (!reader) {
        reader = await openFrameReader(url, { signal: options.signal });
        if (Math.abs(reader.duration - options.duration) > 0.001) throw new Error('The video duration does not match the sampled source.');
      }
      return (await reader.readAt(time)).signature;
    });
  } finally {
    reader?.close();
  }
}
