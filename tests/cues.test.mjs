import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { alignCuts, parseCutReport, labeledShots } from '../cues/alignment.mjs';
import { detectOnsets } from '../cues/onsets.mjs';
import { decodeWav } from '../cues/wav.mjs';
import { makeGuide } from '../tools/make-cue-guide.mjs';

test('percussive guide is original deterministic PCM and recovers independently authored video frames', async () => {
  const { wav, metadata } = makeGuide();
  assert.ok((await readFile(new URL('../assets/horizon-guide.wav', import.meta.url))).equals(wav));
  assert.deepEqual(
    JSON.parse(await readFile(new URL('../assets/horizon-guide.json', import.meta.url), 'utf8')),
    metadata,
  );
  const sound = decodeWav(wav),
    result = detectOnsets(sound.channels, sound.sampleRate);
  assert.equal(result.onsets.length, metadata.score.length);
  for (const [i, o] of result.onsets.entries())
    assert.ok(Math.abs(o.time - metadata.score[i].frame / 24) <= result.hopSeconds);
  const movie = JSON.parse(await readFile(new URL('../assets/demo.json', import.meta.url), 'utf8'));
  const plan = alignCuts(
    movie.cuts,
    result.onsets.map((o) => o.time),
    movie.duration,
    { snapFps: movie.fps },
  );
  assert.equal(plan.matched, 3);
  assert.deepEqual(
    plan.cuts.map((t) => Math.round(t * 24)),
    [74, 154, 231],
  );
  assert.deepEqual(
    labeledShots(parseCutReport(movie), plan.cuts).map((s) => s.label),
    movie.shots.map((s) => s.title),
  );
});

test('transient detection handles close hits, anti-phase stereo, smooth fades and quiet files', () => {
  const sr = 16000,
    n = 2 * sr,
    pulse = new Float32Array(n);
  for (const t of [0.3, 0.335, 0.8, 0.9])
    for (let j = 0; j < sr * 0.025; j++)
      pulse[Math.round(t * sr) + j] +=
        0.6 * Math.exp(-j / (0.004 * sr)) * Math.sin((2 * Math.PI * 1600 * j) / sr);
  const events = detectOnsets([pulse, Float32Array.from(pulse, (v) => -v)], sr).onsets;
  assert.equal(events.length, 3);
  assert.ok(events[0].time >= 0.295 && events[0].time <= 0.34);
  assert.ok(events[2].time - events[1].time > 0.09);
  assert.equal(detectOnsets([pulse], sr, { refractory: 0.018 }).onsets.length, 4);
  for (const x of [
    new Float32Array(n),
    Float32Array.from(
      { length: n },
      (_, i) => 0.5 * Math.min(i / sr, 1) * Math.sin((2 * Math.PI * 440 * i) / sr),
    ),
    Float32Array.from(pulse, (v) => v * 0.001),
  ]) {
    assert.deepEqual(detectOnsets([x], sr).onsets, []);
  }
  assert.throws(() => detectOnsets([Float32Array.of(NaN)], sr));
});

test('global plan keeps endpoints and order, and explains unavailable or shared hits', () => {
  const p = alignCuts([1, 1.2], [0.8, 1.1], 2, { tolerance: 0.2, minShot: 0.1 });
  assert.deepEqual(p.cuts, [0.8, 1.1]);
  const one = alignCuts([1, 1.1], [1.05], 2, { tolerance: 0.15, minShot: 0.05 });
  assert.equal(one.matched, 1);
  assert.equal(one.rows.find((r) => r.onset === null).reason, 'claimed');
  const guard = alignCuts([0.3, 1, 1.4, 1.85], [0.1, 0.79], 2, { tolerance: 0.21, minShot: 0.2 });
  assert.equal(guard.feasible, false);
  assert.deepEqual(guard.shortShots, [{ shot: 5, duration: 0.15 }]);
  const far = alignCuts([0.21, 1], [0.1], 2, { tolerance: 0.15, minShot: 0.2 });
  assert.deepEqual(
    far.rows.map((r) => r.reason),
    ['boundary-or-grid', 'no-onset'],
  );
  const fixed = alignCuts([0.4, 0.65], [0.52], 1.2, { tolerance: 0.13, minShot: 0.25 });
  assert.equal(fixed.matched, 0);
  assert.ok(fixed.rows.every((r) => r.reason === 'minimum-spacing'));
  assert.throws(() => alignCuts([0.5, 0.4], [], 1));
  assert.throws(() => alignCuts([1], [], 1));
  assert.deepEqual(alignCuts([], [], 0.1, { minShot: 0.2 }).shortShots, [{ shot: 1, duration: 0.1 }]);
});

test('short exhaustive oracle agrees with maximum matches, least motion and least frame-rounding error', () => {
  let state = 81;
  const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 8;
  for (let trial = 0; trial < 320; trial++) {
    const pick = (n) =>
      [...new Set(Array.from({ length: n }, () => 1 + (next() % 19)))].sort((a, b) => a - b);
    const cs = pick(2 + (next() % 4)),
      os = pick(1 + (next() % 5)),
      fps = trial % 2 ? null : 5,
      gap = 1 + (next() % 4),
      tol = next() % 5,
      end = 20;
    const result = alignCuts(
      cs.map((x) => x / 10),
      os.map((x) => x / 10),
      end / 10,
      { snapFps: fps, minShot: gap / 10, tolerance: tol / 10 },
    );
    let best = null;
    function search(i, last, seen, n, motion, error) {
      if (i === cs.length) {
        if (end - last < gap) return;
        const score = [-n, motion, error];
        if (
          !best ||
          score[0] < best[0] ||
          (score[0] === best[0] && (score[1] < best[1] || (score[1] === best[1] && score[2] < best[2])))
        )
          best = score;
        return;
      }
      const options = [[-1, cs[i]], ...os.map((v, j) => [j, fps ? Math.round(v / 2) * 2 : v])];
      for (const [j, pos] of options) {
        if (
          pos - last < gap ||
          Math.abs(pos - cs[i]) > tol ||
          (j >= 0 && (seen.has(j) || Math.abs(os[j] - cs[i]) > tol))
        )
          continue;
        const used = new Set(seen);
        if (j >= 0) used.add(j);
        search(
          i + 1,
          pos,
          used,
          n + (j >= 0 ? 1 : 0),
          motion + Math.abs(pos - cs[i]),
          error + (j < 0 ? 0 : Math.abs(os[j] - pos)),
        );
      }
    }
    search(0, 0, new Set(), 0, 0, 0);
    assert.equal(result.feasible, !!best);
    if (best)
      assert.deepEqual(
        [-result.matched, Math.round(result.totalShift * 10), Math.round(result.gridResidual * 10)],
        best,
      );
  }
});

test('accepts saved editor reviews and plain JSON cut lists; rejects inconsistent partitions', () => {
  const saved = {
    format: 'framequarry-review',
    version: 1,
    source: { name: 'four.webm', duration: 3 },
    shots: [
      { start: 0, label: 'A' },
      { start: 1, label: 'B' },
    ],
  };
  assert.deepEqual(parseCutReport(saved).labels, ['A', 'B']);
  assert.equal(parseCutReport([0.2, 1], 2).inferredDuration, true);
  assert.throws(() => parseCutReport([1]));
  assert.throws(() =>
    parseCutReport({
      cuts: [0.5],
      duration: 1,
      shots: [
        { start: 0, end: 0.55 },
        { start: 0.55, end: 1 },
      ],
    }),
  );
  assert.throws(() => parseCutReport({ cuts: [0.5, 0.5], duration: 1 }));
  assert.throws(() => parseCutReport({ cuts: [], duration: 1, fps: 0 }));
});

test('FFmpeg independently decodes the WAV and reveals all score attacks with a simple amplitude gate', async (t) => {
  const path = fileURLToPath(new URL('../assets/horizon-guide.wav', import.meta.url));
  const run = spawnSync(
    process.env.FFMPEG_BIN || 'ffmpeg',
    ['-v', 'error', '-nostdin', '-i', path, '-f', 'f32le', '-c:a', 'pcm_f32le', 'pipe:1'],
    { maxBuffer: 1024 * 1024, windowsHide: true },
  );
  if (run.error?.code === 'ENOENT' && !process.env.FFMPEG_BIN)
    return t.skip('Install FFmpeg or set FFMPEG_BIN for independent decoding.');
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr.toString());
  assert.equal(run.stdout.length, 13 * 12000 * 4);
  const score = JSON.parse(
    await readFile(new URL('../assets/horizon-guide.json', import.meta.url), 'utf8'),
  ).score;
  const edges = [];
  let last = -2400;
  for (let i = 0; i < run.stdout.length / 4; i++)
    if (Math.abs(run.stdout.readFloatLE(4 * i)) > 0.03) {
      if (i - last > 1200) edges.push(i / 12000);
      last = i;
    }
  assert.equal(edges.length, score.length);
  for (const [i, hit] of edges.entries()) assert.ok(Math.abs(hit - score[i].frame / 24) < 0.003);
});
