import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { analyze } from '../tools/analyze.mjs';

const entry = fileURLToPath(new URL('../tools/analyze.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('../assets/demo.webm', import.meta.url));
const truth = JSON.parse(await readFile(new URL('../assets/demo.json', import.meta.url), 'utf8'));
const ffmpeg = process.env.FFMPEG_BIN || 'ffmpeg';
const ffprobe = process.env.FFPROBE_BIN || 'ffprobe';
const missing = [ffmpeg, ffprobe].filter(binary =>
  spawnSync(binary, ['-version'], { stdio: 'ignore', windowsHide: true }).status !== 0);
const integration = { skip: missing.length ? 'Install FFmpeg and FFprobe or set FFMPEG_BIN and FFPROBE_BIN.' : false };

test('help works without external tools; invalid options use stderr', async () => {
  assert.match(await analyze(['--help'], {}), /Usage: node/);
  const bad = spawnSync(process.execPath, [entry, '--format', 'pdf', fixture], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /--format/);
  await assert.rejects(analyze([fixture, '--sample-rate=0']), /--sample-rate/);
  await assert.rejects(analyze([fixture, '--threshold=1.01']), /--threshold/);
  await assert.rejects(analyze([fixture, '--fps=24/0']), /--fps/);
  await assert.rejects(analyze([fixture, '--format', 'edl', '--fps=30000/1001']), /integer --fps/);
  await assert.rejects(analyze([fixture, fixture]), /one local video/);
});

test('a missing probe explains which binary to configure', async () => {
  await assert.rejects(analyze([fixture], { FFPROBE_BIN: join(tmpdir(), 'framequarry-missing-probe-namespace', 'missing') }),
    /ffprobe not found.*FFPROBE_BIN/);
});

test('the published demo matches all three known edits within one sampling interval', integration, () => {
  const result = spawnSync(process.execPath, [entry, fixture], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const report = JSON.parse(result.stdout);
  assert.equal(report.source, 'demo.webm');
  assert.equal(report.duration, truth.duration);
  assert.equal(report.cuts.length, truth.cuts.length);
  report.cuts.forEach((cut, i) => assert.ok(Math.abs(cut - truth.cuts[i]) <= 1 / report.sampleRate));
  assert.equal(report.shots[0].start, 0);
  assert.equal(report.shots.at(-1).end, truth.duration);
  report.shots.slice(1).forEach((shot, i) => assert.equal(shot.start, report.shots[i].end));
});

test('all export formats work for a copied file with a leading dash, spaces and URI punctuation', integration, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'framequarry-cli-'));
  try {
    const name = '-test #1&.webm';
    await copyFile(fixture, join(dir, name));
    function render(format, ...options) {
      return execFileSync(process.execPath, [entry, '--format', format, ...options, '--', name],
        { cwd: dir, encoding: 'utf8', windowsHide: true });
    }
    assert.match(render('csv'), /^shot,start_seconds,end_seconds,duration_seconds,label\r?\n1,0,3,/);
    assert.match(render('srt'), /^1\r?\n00:00:00,000 --> 00:00:03,000/);
    assert.match(render('edl'), /\* SOURCE FILE: -test #1&.webm/);
    const timeline = JSON.parse(render('otio', '--fps', '30000/1001'));
    const clip = timeline.tracks.children[0].children[0];
    assert.equal(clip.media_reference.target_url, encodeURIComponent(name));
    assert.equal(clip.source_range.duration.rate, 30000 / 1001);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a video ending before its audio produces a visual timeline with the video duration', integration, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'framequarry-duration-'));
  try {
    const file = join(dir, 'audio-tail.mkv');
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=48x32:r=10:d=1',
      '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono:d=2', '-c:v', 'ffv1', '-c:a', 'pcm_s16le', file],
    { windowsHide: true });
    const report = JSON.parse(await analyze([file]));
    assert.equal(report.duration, 1);
    assert.deepEqual(report.shots, [{ start: 0, end: 1 }]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
