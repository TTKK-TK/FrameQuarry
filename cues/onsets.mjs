// Positive changes in log-energy across a lowpass filterbank. Each channel
// contributes energy independently so opposite-phase hits remain visible.
const median = (values) => {
  const s = values.slice().sort((a, b) => a - b),
    m = s.length >>> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export function detectOnsets(channels, sampleRate, { refractory = 0.065, sensitivity = 1 } = {}) {
  if (
    !Array.isArray(channels) ||
    channels.length < 1 ||
    channels.length > 8 ||
    !Number.isInteger(sampleRate) ||
    sampleRate < 1 ||
    sampleRate > 384000
  )
    throw RangeError('Invalid PCM channels or sample rate.');
  const length = channels[0]?.length;
  if (
    !length ||
    length * channels.length > 12000000 ||
    channels.some((ch) => !(ch instanceof Float32Array) || ch.length !== length)
  )
    throw RangeError('Expected bounded nonempty planar PCM channels.');
  if (
    !Number.isFinite(refractory) ||
    refractory < 0.015 ||
    refractory > 0.5 ||
    !Number.isFinite(sensitivity) ||
    sensitivity < 0.5 ||
    sensitivity > 2
  )
    throw RangeError('Invalid onset separation or sensitivity.');
  const hop = Math.max(1, Math.round(sampleRate * 0.005), Math.ceil(length / 50000)),
    dt = hop / sampleRate;
  const blocks = Math.ceil(length / hop),
    novelty = new Float64Array(blocks),
    levels = new Float64Array(blocks);
  const gains = [110, 350, 1100, 3200]
    .filter((f) => f < sampleRate * 0.4)
    .map((f) => 1 - Math.exp((-2 * Math.PI * f) / sampleRate));
  const bands = gains.length + 1,
    previous = new Float64Array(bands),
    energy = new Float64Array(bands);
  const filters = channels.map(() => new Float64Array(gains.length));
  const wave = new Float32Array(Math.min(960, blocks));
  for (let block = 0; block < blocks; block++) {
    energy.fill(0);
    let total = 0,
      peak = 0;
    const first = block * hop,
      end = Math.min(length, first + hop),
      count = (end - first) * channels.length;
    for (const [c, ch] of channels.entries()) {
      const low = filters[c];
      for (let i = first; i < end; i++) {
        const x = ch[i];
        if (!Number.isFinite(x)) throw RangeError('Non-finite PCM sample.');
        total += x * x;
        peak = Math.max(peak, Math.abs(x));
        let prev = 0;
        for (let b = 0; b < gains.length; b++) {
          low[b] += gains[b] * (x - low[b]);
          const v = low[b] - prev;
          energy[b] += v * v;
          prev = low[b];
        }
        const high = x - prev;
        energy[bands - 1] += high * high;
      }
    }
    const wi = Math.floor((block * wave.length) / blocks);
    wave[wi] = Math.max(wave[wi], peak);
    levels[block] = 10 * Math.log10(Math.max(1e-12, total / count));
    let flux = 0;
    for (let b = 0; b < bands; b++) {
      const level = Math.log1p(60 * Math.sqrt(energy[b] / count));
      flux += Math.max(0, level - previous[b]);
      previous[b] = level;
    }
    novelty[block] = flux / bands;
  }
  const local = Math.max(2, Math.min(30, Math.round(0.14 / dt))),
    peaks = [];
  for (let i = 0; i < blocks; i++) {
    const value = novelty[i];
    if (
      levels[i] < -45 ||
      value < 0.12 / sensitivity ||
      value <= (novelty[i - 1] ?? -1) ||
      value < (novelty[i + 1] ?? -1)
    )
      continue;
    const flank = [];
    for (let j = Math.max(0, i - local); j <= Math.min(blocks - 1, i + local); j++)
      if (Math.abs(j - i) > 1) flank.push(novelty[j]);
    const background = flank.length ? median(flank) : 0,
      deviation = flank.length ? median(flank.map((v) => Math.abs(v - background))) : 0;
    const score = value - background - 3 * deviation;
    if (score >= 0.12 / sensitivity) peaks.push({ time: i * dt, strength: score, levelDbFS: levels[i] });
  }
  // Strongest-first suppression avoids a string of small echoes moving an
  // already selected event. A block-index bitmap keeps this step bounded.
  peaks.sort((a, b) => b.strength - a.strength || a.time - b.time);
  const occupied = new Uint8Array(blocks),
    spread = Math.max(0, Math.ceil(refractory / dt - 1e-10) - 1),
    onsets = [];
  for (const p of peaks) {
    const i = Math.round(p.time / dt);
    if (occupied[i]) continue;
    onsets.push(p);
    occupied.fill(1, Math.max(0, i - spread), Math.min(blocks, i + spread + 1));
  }
  onsets.sort((a, b) => a.time - b.time);
  return {
    onsets,
    wave,
    duration: length / sampleRate,
    hopSamples: hop,
    hopSeconds: dt,
    refractory,
    sensitivity,
  };
}
