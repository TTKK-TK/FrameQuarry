import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { gradualCandidates } from '../lib/gradual.mjs';
import { encodeSamples, decodeSamples } from '../lib/signature-file.mjs';
import { detectCuts } from '../lib/analysis.mjs';
import { evaluateCuts } from '../lib/benchmark.mjs';

const sampleURL = new URL('../assets/signal-platform.fqs', import.meta.url);
function sequence(count, fn, rate = 12) {
  return Array.from({ length: count }, (_, i) => ({
    time: i / rate,
    signature: Float32Array.from({ length: 60 }, (_, k) => fn(i, k)),
  }));
}
test('a sustained colour blend has two boundaries and coherent progression at several sample rates', () => {
  for (const rate of [6, 12, 24]) {
    const f = sequence(
      4 * rate,
      (i, k) => {
        const u = Math.max(0, Math.min(1, (i / rate - 1) / 1.5));
        return 0.25 + (k % 3 === 0 ? 0.5 : -0.15) * u;
      },
      rate
    );
    const h = gradualCandidates(f);
    assert.equal(h.length, 1);
    assert.equal(h[0].kind, 'dissolve');
    assert.equal(h[0].start, 1);
    assert.equal(h[0].end, 2.5);
    assert.ok(h[0].coherence > 0.999);
  }
});
test('a fade through black has a dark interior and independently sustained flanks', () => {
  const f = sequence(72, (i) =>
    i < 18 ? 0.7 : i < 30 ? (0.7 * (30 - i)) / 12 : i < 42 ? (0.5 * (i - 30)) / 12 : 0.5
  );
  const [t] = gradualCandidates(f);
  assert.equal(t.kind, 'dip');
  assert.equal(t.black, 2.5);
  assert.equal(t.start, 1.5);
  assert.equal(t.end, 3.5);
});
test('one-frame flash, single hard cut, static darkness, and noncoherent colour oscillation yield no intervals', () => {
  for (const f of [
    (i) => (i === 16 ? 0.95 : 0.2),
    (i) => (i < 14 ? 0.1 : 0.9),
    () => 0,
    (i) => 0.5 + 0.22 * Math.sin(i * 1.1),
  ]) {
    assert.deepEqual(gradualCandidates(sequence(70, f)), []);
  }
  assert.deepEqual(gradualCandidates(sequence(2, () => 0.3)), []);
  assert.throws(() => gradualCandidates(sequence(30, () => NaN)), /finite/);
  assert.throws(
    () =>
      gradualCandidates(
        sequence(30, () => 0.2),
        { minDuration: 4, maxDuration: 1 }
      ),
    /limits/
  );
});
test('the published file covers 672 sampling instants of the encoded film; both authored intervals can be reproduced', async () => {
  const raw = await readFile(sampleURL),
    { duration, sampleRate, samples } = decodeSamples(raw);
  const truth = JSON.parse(await readFile(new URL('../assets/signal-platform.json', import.meta.url)));
  assert.equal(samples.length, 672);
  assert.equal(sampleRate, 24);
  assert.equal(duration, truth.duration);
  assert.deepEqual(Buffer.from(encodeSamples(samples, 24, duration)), raw);
  const low = samples.filter((_, i) => i % 2 === 0),
    gradual = gradualCandidates(low);
  assert.deepEqual(
    gradual.map(({ kind, start, end }) => ({ kind, start, end })),
    truth.gradual.map(({ kind, start, end }) => ({ kind, start, end }))
  );
  const cuts = detectCuts(low, { duration, minShot: 0.35, threshold: 0.16 });
  const checked = evaluateCuts(truth.cuts, cuts, { tolerance: 0.1 });
  assert.equal(checked.truePositives, 4);
  assert.equal(checked.falseNegatives, 2);
  const full = gradualCandidates(samples);
  assert.equal(full.length, 2);
  for (const [i, t] of full.entries()) {
    assert.equal(t.kind, truth.gradual[i].kind);
    assert.ok(Math.abs(t.start - truth.gradual[i].start) <= 1 / 24 + 1e-8);
    assert.ok(Math.abs(t.end - truth.gradual[i].end) <= 1 / 24 + 1e-8);
  }
  assert.ok(
    !detectCuts(samples, { duration, minShot: 0.35, threshold: 0.16 }).some(
      (t) => Math.abs(t - 5.25) < 0.15
    )
  );
});
test('feature file rejects malformed headers, offsets and invalid floats', () => {
  const source = sequence(20, () => 0.25, 10);
  const bytes = encodeSamples(source, 10, 2);
  assert.equal(decodeSamples(new Uint8Array([0, ...bytes]).subarray(1)).samples[1].time, 0.1);
  assert.throws(() => decodeSamples(bytes.subarray(0, 60)), /Invalid/);
  const bad = bytes.slice();
  new DataView(bad.buffer).setFloat32(32, NaN, true);
  assert.throws(() => decodeSamples(bad), /component/);
  source[1].time = 0.03;
  assert.throws(() => encodeSamples(source, 10, 2), /uniform/);
});
