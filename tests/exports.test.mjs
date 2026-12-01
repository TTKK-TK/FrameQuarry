import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTime, toCSV, toSRT, toEDL, toOTIO } from '../lib/exports.mjs';

test('clock rounds milliseconds before splitting hours, minutes and seconds', () => {
  assert.equal(formatTime(0), '00:00.000');
  assert.equal(formatTime(7.045), '00:07.045');
  assert.equal(formatTime(59.9996), '01:00.000');
  assert.equal(formatTime(3599.9996), '01:00:00.000');
  assert.equal(formatTime(360000), '100:00:00.000');
  for (const invalid of [undefined, null, '1', NaN, Infinity, -1, Number.MAX_VALUE]) {
    assert.throws(() => formatTime(invalid), RangeError);
  }
});

test('CSV uses source seconds and escapes Unicode labels, commas, embedded quotes and newlines', () => {
  const csv = toCSV([{ start: 0.1, end: 0.3, label: '教学,"近景"\n第二行' }]);
  assert.equal(csv, 'shot,start_seconds,end_seconds,duration_seconds,label\r\n1,0.1,0.3,0.2,"教学,""近景""\n第二行"\r\n');
  assert.match(toCSV([{ start: 0, end: 1 }]), /"Shot 001"/u);
});

test('CSV protects labels that spreadsheet applications could evaluate', () => {
  for (const label of ['=1+1', '\tformula', '  +1', '-1', '@SUM(1)', '＠SUM(2)', '\n=1']) {
    assert.ok(toCSV([{ start: 0, end: 1, label }]).includes('"' + "'" + label + '"'));
  }
});

test('SRT uses original timestamps, plain-text captions and distinct cue blocks', () => {
  const srt = toSRT([
    { start: 3599.9996, end: 3601.5, label: '开场\n\n<i>&</i>' },
    { start: 3603, end: 3605 },
  ]);
  assert.equal(srt,
    '1\r\n01:00:00,000 --> 01:00:01,500\r\n开场 &lt;i&gt;&amp;&lt;/i&gt;\r\n\r\n' +
    '2\r\n01:00:03,000 --> 01:00:05,000\r\nShot 002\r\n\r\n');
});

test('EDL keeps source in/out and uses sequential record time for disjoint selections', () => {
  const text = toEDL([{ start: 1.49, end: 2.04, label: '一\r\nTITLE: x' }, { start: 5, end: 6.5 }], {
    fps: 25, title: '粗剪', source: 'camera001_long.MOV',
  });
  assert.ok(text.startsWith('TITLE: 粗剪\r\nFCM: NON-DROP FRAME\r\n'));
  assert.match(text, /001  CAMERA00 V\s+C\s+00:00:01:12 00:00:02:01 00:00:00:00 00:00:00:14/u);
  assert.match(text, /002  CAMERA00 V\s+C\s+00:00:05:00 00:00:06:13 00:00:00:14 00:00:02:02/u);
  assert.ok(text.includes('* FROM CLIP NAME: 一 TITLE: x'));
  assert.ok(text.includes('* SOURCE FILE: camera001_long.MOV'));
  assert.match(toEDL([{ start: 0, end: 1 }], { source: '镜头.mov' }), /^001  AX\s+V/mu);
});

test('EDL rejects unrepresentable rates, 24-hour timecodes and overflowing event counts', () => {
  for (const fps of [23.976, 0, 100, '24', NaN]) assert.throws(() => toEDL([], { fps }), RangeError);
  assert.throws(() => toEDL([{ start: 86399, end: 86400 }]), /24 hours/u);
  const shots = Array.from({ length: 1000 }, () => ({ start: 0, end: 1 }));
  assert.throws(() => toEDL(shots), /999/u);
});

test('OTIO emits a video track with an external reference and frame-exact source ranges', () => {
  const fps = 24000 / 1001;
  const source = '视频 "A".mp4';
  const shots = [{ start: 10 / fps, end: 22 / fps, label: '桥' }, { start: 150 / fps, end: 201 / fps }];
  const timeline = JSON.parse(toOTIO(shots, { fps, title: '片段', source }));
  assert.equal(timeline.OTIO_SCHEMA, 'Timeline.1');
  assert.equal(timeline.name, '片段');
  assert.deepEqual(timeline.global_start_time, { OTIO_SCHEMA: 'RationalTime.1', value: 0, rate: fps });
  assert.equal(timeline.tracks.OTIO_SCHEMA, 'Stack.1');
  const [track] = timeline.tracks.children;
  assert.equal(track.kind, 'Video');
  const clips = track.children;
  assert.deepEqual(clips.map(clip => clip.name), ['桥', 'Shot 002']);
  assert.deepEqual(clips.map(clip => clip.source_range.start_time.value), [10, 150]);
  assert.deepEqual(clips.map(clip => clip.source_range.duration.value), [12, 51]);
  assert.equal(clips[0].source_range.duration.rate, fps);
  assert.equal(clips[0].media_reference.OTIO_SCHEMA, 'ExternalReference.1');
  assert.equal(clips[0].media_reference.target_url, source);
  const missing = JSON.parse(toOTIO(shots)).tracks.children[0].children[0].media_reference;
  assert.equal(missing.OTIO_SCHEMA, 'MissingReference.1');
});

test('invalid input is rejected before exporting and empty timelines are valid', () => {
  assert.equal(toSRT([]), '');
  assert.equal(JSON.parse(toOTIO([])).tracks.children[0].children.length, 0);
  assert.throws(() => toOTIO([], { fps: Infinity }), RangeError);
  for (const write of [toCSV, toSRT, toEDL, toOTIO]) {
    assert.throws(() => write(null), TypeError);
    assert.throws(() => write([{ start: 1, end: 1 }]), RangeError);
    assert.throws(() => write([{ start: -1, end: 1 }]), RangeError);
    assert.throws(() => write([{ start: 0, end: Infinity }]), RangeError);
    assert.throws(() => write([{ start: 0, end: 1, label: {} }]), TypeError);
  }
  for (const write of [toSRT, toEDL, toOTIO]) {
    assert.throws(() => write([{ start: 0, end: 0.0001 }]), /too short/u);
  }
});
