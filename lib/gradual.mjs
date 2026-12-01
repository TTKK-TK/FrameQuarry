// A frame signature starts with RGB means for 4 × 3 spatial regions.
// Work in that region space: an ideal dissolve follows a line between its endpoints.
const layoutSize = 36;
function luminance(v) {
  let y = 0;
  for (let i = 0; i < layoutSize; i += 3) y += 0.2126 * v[i] + 0.7152 * v[i + 1] + 0.0722 * v[i + 2];
  return y / 12;
}
function distance(a, b) {
  let sum = 0;
  for (let k = 0; k < layoutSize; k++) sum += (a[k] - b[k]) ** 2;
  return Math.sqrt(sum / layoutSize);
}
function inspect(samples) {
  if (!Array.isArray(samples) || samples.length > 36000)
    throw RangeError('Expected at most 36,000 sampled frames.');
  let previous = -Infinity;
  for (const f of samples) {
    if (
      !Number.isFinite(f.time) ||
      f.time < 0 ||
      f.time <= previous ||
      !f.signature ||
      f.signature.length < layoutSize
    )
      throw TypeError('Invalid sample time or spatial signature.');
    for (let k = 0; k < layoutSize; k++)
      if (!Number.isFinite(f.signature[k]) || f.signature[k] < 0 || f.signature[k] > 1.00001)
        throw RangeError('Spatial RGB means must be finite values between zero and one.');
    previous = f.time;
  }
}
function median(arr) {
  const a = arr.slice().sort((x, y) => x - y);
  return a.length % 2 ? a[a.length >> 1] : (a[a.length / 2] + a[a.length / 2 - 1]) / 2;
}

export function gradualCandidates(
  samples,
  { minDuration = 0.4, maxDuration = 3.6, minChange = 0.095 } = {}
) {
  inspect(samples);
  if (
    !Number.isFinite(minDuration) ||
    !Number.isFinite(maxDuration) ||
    minDuration <= 0 ||
    maxDuration < minDuration ||
    maxDuration > 12 ||
    !Number.isFinite(minChange) ||
    minChange <= 0 ||
    minChange > 1
  )
    throw RangeError('Invalid transition limits.');
  if (samples.length < 4) return [];
  const times = samples.map((s) => s.time),
    y = samples.map((s) => luminance(s.signature));
  const steps = times.slice(1).map((t, i) => t - times[i]),
    dt = median(steps);
  const speed = [
    0,
    ...steps.map((d, i) => distance(samples[i].signature, samples[i + 1].signature) / d),
  ];
  const typical = median(speed.slice(1)),
    threshold = Math.max(0.035, Math.min(0.16, typical * 3));
  const active = speed.map((v, i) => i > 0 && v >= threshold && steps[i - 1] <= 2.5 * dt);
  // A repeated coded picture or a rounded PTS can insert a single nearly
  // stationary sample inside an otherwise smooth transition.
  const support = active.slice();
  for (let j = 2; j < active.length - 1; j++) {
    if (!active[j] && active[j - 1] && active[j + 1] && steps[j - 1] <= Math.min(0.14, 1.6 * dt))
      support[j] = true;
  }
  const candidates = [];
  function evaluate(first, last) {
    const span = times[last] - times[first];
    if (span < minDuration - 1e-8 || span > maxDuration + 1e-8 || last - first < 3) return;
    const a = samples[first].signature,
      b = samples[last].signature;
    let travel = 0,
      peak = 0,
      lowIndex = first;
    for (let i = first + 1; i <= last; i++) {
      const amount = speed[i] * (times[i] - times[i - 1]);
      travel += amount;
      peak = Math.max(peak, amount);
      if (y[i] < y[lowIndex]) lowIndex = i;
    }
    if (travel < minChange || peak / travel > 0.46) return;
    const left = y[first] - y[lowIndex],
      right = y[last] - y[lowIndex];
    // A dip must darken and brighten over multiple samples; a single black frame doesn't qualify.
    if (
      lowIndex - first >= 2 &&
      last - lowIndex >= 2 &&
      y[lowIndex] <= 0.065 &&
      Math.min(left, right) >= 0.09
    ) {
      let backtrack = 0;
      for (let j = first + 1; j <= last; j++)
        backtrack += Math.max(0, (j <= lowIndex ? 1 : -1) * (y[j] - y[j - 1]));
      const coherence = 1 - backtrack / Math.max(0.001, left + right);
      if (coherence >= 0.82) {
        candidates.push({
          kind: 'dip',
          start: times[first],
          end: times[last],
          black: times[lowIndex],
          coherence: Math.min(1, coherence),
        });
        return;
      }
    }
    const chord = distance(a, b);
    if (chord < minChange || chord / travel < 0.68) return;
    let error = 0,
      scatter = 0,
      lastProgress = 0,
      backtrack = 0;
    const norm = chord * chord * layoutSize;
    for (let i = first + 1; i < last; i++) {
      const f = samples[i].signature;
      let projection = 0;
      for (let j = 0; j < layoutSize; j++) projection += (f[j] - a[j]) * (b[j] - a[j]);
      const u = projection / norm;
      backtrack += Math.max(0, lastProgress - u);
      lastProgress = u;
      for (let j = 0; j < layoutSize; j++) {
        const offset = f[j] - a[j];
        error += (offset - u * (b[j] - a[j])) ** 2;
        scatter += offset ** 2;
      }
    }
    const coherence = Math.max(0, 1 - Math.sqrt(error / Math.max(1e-9, scatter)));
    if (coherence >= 0.72 && backtrack <= 0.18)
      candidates.push({ kind: 'dissolve', start: times[first], end: times[last], coherence });
  }
  let i = 1;
  while (i < active.length) {
    if (!support[i]) {
      i++;
      continue;
    }
    const first = i - 1;
    while (i + 1 < support.length && support[i + 1]) i++;
    evaluate(first, i);
    i++;
  }
  return candidates;
}
