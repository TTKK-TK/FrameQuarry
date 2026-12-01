// A fixed lattice keeps memory per sampled frame constant, even for 4K footage.
const columns = 4;
const rows = 3;
const probes = 6;
const bins = 8;
const colorCount = columns * rows * 3;
const featureCount = colorCount + 3 * bins;

/** Build a compact color/layout descriptor from an RGBA8 frame. Alpha is ignored. */
export function frameSignature(rgba, width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
    throw new RangeError('Frame dimensions must be positive integers');
  }
  if (!(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) || rgba.length !== width * height * 4) {
    throw new TypeError('Expected width × height × 4 bytes of RGBA pixels');
  }

  const signature = new Float32Array(featureCount);
  const probeWidth = columns * probes;
  const probeHeight = rows * probes;
  for (let y = 0; y < probeHeight; y++) {
    const sourceY = Math.floor((y + 0.5) * height / probeHeight);
    const tileRow = Math.floor(y / probes) * columns;
    for (let x = 0; x < probeWidth; x++) {
      const sourceX = Math.floor((x + 0.5) * width / probeWidth);
      const pixel = (sourceY * width + sourceX) * 4;
      const tile = (tileRow + Math.floor(x / probes)) * 3;
      for (let channel = 0; channel < 3; channel++) {
        const value = rgba[pixel + channel] / 255;
        signature[tile + channel] += value;
        // Share a value between neighboring bins so gentle exposure changes
        // don't cause a discontinuity when a value crosses a bin boundary.
        const bin = value * (bins - 1);
        const lower = Math.floor(bin);
        const upperWeight = bin - lower;
        const offset = colorCount + channel * bins + lower;
        signature[offset] += 1 - upperWeight;
        if (upperWeight > 0) signature[offset + 1] += upperWeight;
      }
    }
  }
  for (let i = 0; i < colorCount; i++) signature[i] /= probes * probes;
  for (let i = colorCount; i < featureCount; i++) signature[i] /= probeWidth * probeHeight;
  return signature;
}

/** Compare two descriptors. Zero is identical, one is a black-to-white change. */
export function signatureDistance(a, b) {
  if (a?.length !== featureCount || b?.length !== featureCount) {
    throw new TypeError('Expected two frame signatures of equal, supported dimensions');
  }
  let layout = 0;
  for (let i = 0; i < colorCount; i += 3) {
    const red = a[i] - b[i];
    const green = a[i + 1] - b[i + 1];
    const blue = a[i + 2] - b[i + 2];
    layout += Math.sqrt((red * red + green * green + blue * blue) / 3);
  }
  layout /= columns * rows;

  let unmatched = 0;
  let transport = 0;
  for (let channel = 0; channel < 3; channel++) {
    let cumulative = 0;
    for (let bin = 0; bin < bins; bin++) {
      const index = colorCount + channel * bins + bin;
      const delta = a[index] - b[index];
      unmatched += Math.abs(delta);
      cumulative += delta;
      if (bin < bins - 1) transport += Math.abs(cumulative);
    }
  }
  // Histogram overlap responds to a change in palette. Transport accounts for
  // how far the colors moved, distinguishing nearby shades from distant ones.
  const result = 0.65 * layout + 0.20 * unmatched / 6 + 0.15 * transport / (3 * (bins - 1));
  return Math.min(1, Math.max(0, result));
}

function fitsLength(length, minimum) {
  // Browser timestamps are in floating-point seconds (e.g. 1.2 - 0.9).
  return length >= minimum - 1e-9;
}

// Weighted interval scheduling: maximize total supported change while satisfying
// the minimum shot length, including when three candidates compete for space.
function selectSeparated(candidates, minShot) {
  const best = new Float64Array(candidates.length + 1);
  const link = new Int32Array(candidates.length + 1);
  const taken = new Uint8Array(candidates.length + 1);
  let compatible = 0;
  for (let i = 1; i <= candidates.length; i++) {
    const current = candidates[i - 1];
    while (compatible < i - 1 && fitsLength(current.time - candidates[compatible].time, minShot)) compatible++;
    const score = best[compatible] + current.score;
    if (score > best[i - 1]) {
      best[i] = score;
      link[i] = compatible;
      taken[i] = 1;
    } else {
      best[i] = best[i - 1];
      link[i] = i - 1;
    }
  }
  const selected = [];
  for (let i = candidates.length; i > 0; i = link[i]) {
    if (taken[i]) selected.push(candidates[i - 1].time);
  }
  return selected.reverse();
}

/**
 * Find hard cuts in chronological samples { time: seconds, signature }.
 * A reported time is the first sample of the new shot, not an interpolated
 * frame boundary. A change must persist beyond a single sample for confirmation.
 * Supply the media duration to enforce minimum shot lengths at both ends.
 */
export function detectCuts(samples, { threshold = 0.25, minShot = 0.6, duration } = {}) {
  if (!Array.isArray(samples)) throw new TypeError('Expected a chronological array of samples');
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) throw new RangeError('Threshold must be between 0 and 1');
  if (!Number.isFinite(minShot) || minShot < 0) throw new RangeError('Minimum shot length must be nonnegative');
  if (duration !== undefined && (!Number.isFinite(duration) || duration < 0)) throw new RangeError('Duration must be nonnegative');
  let previousTime = -1;
  for (const sample of samples) {
    if (!Number.isFinite(sample?.time) || sample.time < 0 || sample.time <= previousTime || sample.time > (duration ?? Infinity)) {
      throw new RangeError('Sample times must be increasing and within the clip');
    }
    if (sample.signature?.length !== featureCount) throw new TypeError('Invalid sample signature');
    previousTime = sample.time;
  }
  if (samples.length < 3) return [];

  const stable = [samples[0]];
  for (let i = 1; i < samples.length - 1; i++) {
    const before = stable[stable.length - 1].signature;
    const current = samples[i].signature;
    const after = samples[i + 1].signature;
    const jump = signatureDistance(before, current);
    if (jump > 0 && jump >= threshold && signatureDistance(current, after) >= threshold &&
        signatureDistance(before, after) < jump * 0.45) continue;
    // Sampling a quantized video clock can hold a one-frame flash for two or
    // more sampling instants. Only discard a held excursion that returns to
    // its starting field well inside the user's shortest eligible shot.
    if (jump > 0 && jump >= threshold && minShot > 0) {
      const until = samples[i].time + Math.min(0.12, minShot * 0.5);
      let end = i + 1;
      while (end < samples.length - 1 && end - i < 8 && samples[end].time < until &&
        signatureDistance(current, samples[end].signature) < jump * 0.08) end++;
      if (end > i + 1 && samples[end].time <= until && signatureDistance(before,samples[end].signature) < jump*.3) {
        i = end - 1;
        continue;
      }
    }
    stable.push(samples[i]);
  }
  stable.push(samples[samples.length - 1]);

  const candidates = [];
  for (let i = 1; i < stable.length - 1; i++) {
    const { time, signature } = stable[i];
    if (time === 0 || !fitsLength(time, minShot) || (duration !== undefined && !fitsLength(duration - time, minShot))) continue;
    const before = stable[i - 1].signature;
    const jump = signatureDistance(before, signature);
    if (jump === 0 || jump < threshold) continue;
    const after = stable[i + 1].signature;
    const confirmed = signatureDistance(before, after);
    if (confirmed < threshold * 0.75 || confirmed <= signatureDistance(signature, after) * 0.9) continue;
    // Give a stable two-sided change more weight than a single noisy jump.
    const score = (jump + confirmed) / 2;
    candidates.push({ time, score });
  }
  return selectSeparated(candidates, minShot);
}

/** Return a sorted, gap-free partition of [0, duration] from interior cut times. */
export function buildShots(cuts, duration) {
  if (!Array.isArray(cuts)) throw new TypeError('Expected an array of cut times');
  if (!Number.isFinite(duration) || duration < 0) throw new RangeError('Duration must be nonnegative');
  if (duration === 0) return [];
  const interior = [...new Set(cuts.filter(time => Number.isFinite(time) && time > 0 && time < duration))];
  interior.sort((a, b) => a - b);
  const edges = [0, ...interior, duration];
  return edges.slice(1).map((end, i) => ({ start: edges[i], end }));
}
