import test from 'node:test';
import assert from 'node:assert/strict';
import { Review } from '../lib/review.mjs';

test('retiming preserves names and the complete operation can be undone', () => {
  const review = new Review(12, [3, 6.6]);
  review.rename(2, '第三个镜头');
  assert.equal(review.retime([3, 6.5]), true);
  assert.deepEqual(review.shots[2], {start:6.5,end:12,label:'第三个镜头'});
  assert.equal(review.retime([3, 3]), false);
  assert.equal(review.retime([3]), false);
  assert.equal(review.retime([3, Infinity]), false);
  review.undo();
  assert.equal(review.shots[2].start, 6.6);
  assert.equal(review.shots[2].label, '第三个镜头');
});

const source = { sourceName: 'horizons.webm', duration: 8 };

test('construction creates a covered partition and never mutates supplied cuts', () => {
  const cuts = [3, 0, 3.0001, 5, NaN, -1, 8, 1, 3, 7.9999];
  const original = cuts.slice();
  const review = new Review(8, cuts);
  assert.deepEqual(review.shots, [
    { start: 0, end: 1, label: '' }, { start: 1, end: 3, label: '' },
    { start: 3, end: 5, label: '' }, { start: 5, end: 8, label: '' },
  ]);
  assert.deepEqual(cuts, original);
  review.shots[0].label = 'not an edit';
  assert.equal(review.shots[0].label, '');
  assert.equal(review.canUndo, false);
  assert.equal(review.canRedo, false);
});

test('split and merge retain the leading label, and undo recovers a deleted label', () => {
  const review = new Review(8, [4]);
  assert.equal(review.rename(0, ' Arrival '), true);
  assert.equal(review.rename(1, 'Horizon'), true);
  assert.equal(review.split(1.75), true);
  assert.deepEqual(review.shots.map(s => s.label), ['Arrival', '', 'Horizon']);
  assert.equal(review.rename(1, 'Close-up'), true);
  assert.equal(review.merge(1), true);
  assert.deepEqual(review.shots.map(s => s.label), ['Arrival', 'Horizon']);
  assert.equal(review.undo(), true);
  assert.deepEqual(review.shots.map(s => s.label), ['Arrival', 'Close-up', 'Horizon']);
  assert.equal(review.redo(), true);
  assert.deepEqual(review.shots.map(s => s.end), [4, 8]);
});

test('sub-millisecond edits and repeated edits leave history untouched', () => {
  const review = new Review(2, [1]);
  for (const t of [NaN, Infinity, -2, 0, 0.0001, 0.9999, 1, 1.0005, 1.9995, 2]) assert.equal(review.split(t), false);
  for (const i of [-1, 0, 1.5, 2]) assert.equal(review.merge(i), false);
  assert.equal(review.rename(99, 'label'), false);
  assert.equal(review.rename(0, ''), false);
  assert.equal(review.rename(0, 'a\nb'), false);
  assert.equal(review.rename(0, 'x'.repeat(257)), false);
  assert.equal(review.replaceCuts([1, 1, 2, NaN]), false);
  assert.equal(review.canUndo, false);
  assert.equal(review.split(0.999), true);
  assert.equal(review.split(1.001), true);
});

test('reanalysis retains labels on matching timestamps without moving them to other shots', () => {
  const review = new Review(8, [0.3, 2, 6]);
  for (const [i, label] of ['Open', 'Door', 'Sky', 'End'].entries()) review.rename(i, label);
  assert.equal(review.replaceCuts([0.1 + 0.2, 3.5, 6]), true);
  assert.deepEqual(review.shots.map(s => s.label), ['Open', 'Door', '', 'End']);
  assert.equal(review.replaceCuts([6, 3.5, 0.3]), false);
  review.undo();
  assert.equal(review.shots[2].label, 'Sky');
  review.rename(2, 'Skyline');
  assert.equal(review.canRedo, false);
  assert.equal(review.redo(), false);
});

test('undo memory is bounded to the last 64 actual edits', () => {
  const review = new Review(6);
  for (let i = 0; i < 90; i++) assert.equal(review.rename(0, String(i)), true);
  let back = 0;
  while (review.undo()) back++;
  assert.equal(back, 64);
  assert.equal(review.shots[0].label, '25');
  let forward = 0;
  while (review.redo()) forward++;
  assert.equal(forward, 64);
  assert.equal(review.shots[0].label, '89');
});

test('version 1 export stores only source basename, duration, cut starts and labels', () => {
  const review = new Review(8, [2.25]);
  review.rename(0, '山脊, I');
  review.rename(1, 'Blue "hour"');
  const json = review.serialize('C:\\Users\\someone\\Videos\\horizons.webm');
  const expected = {
    format: 'framequarry-review', version: 1,
    source: { name: 'horizons.webm', duration: 8 },
    shots: [{ start: 0, label: '山脊, I' }, { start: 2.25, label: 'Blue "hour"' }],
  };
  assert.deepEqual(JSON.parse(json), expected);
  assert.equal(review.serialize('/home/user/video/horizons.webm'), json);
  const loaded = Review.restore(json, source);
  assert.deepEqual(loaded.shots, review.shots);
  assert.equal(loaded.canUndo, false);
  assert.equal(loaded.canRedo, false);
  assert.equal(loaded.split(4), true);
  assert.equal(review.shots.length, 2);
});

test('a saved review requires the same basename and measured duration within 1 ms', () => {
  const json = new Review(8, [3]).serialize(source.sourceName);
  assert.throws(() => Review.restore(json, { ...source, sourceName: 'other.webm' }), /different source/);
  assert.throws(() => Review.restore(json, { ...source, duration: 8.025 }), /different source/);
  assert.deepEqual(Review.restore(json, { ...source, duration: 8.0005 }).shots.at(-1), { start: 3, end: 8.0005, label: '' });
  assert.throws(() => Review.restore(json, { ...source, duration: -1 }), RangeError);
  assert.throws(() => new Review(8).serialize('C:\\folder\\'), TypeError);
  const empty = new Review(0).serialize('empty.webm');
  assert.deepEqual(Review.restore(empty, { sourceName: 'empty.webm', duration: 0 }).shots, []);
  assert.throws(() => Review.restore(empty, { sourceName: 'empty.webm', duration: 0.0001 }));
  assert.deepEqual(new Review(0.0001).shots, [{ start: 0, end: 0.0001, label: '' }]);
});

test('imports reject missing, unknown, unsorted, extra, or invalid entries', () => {
  const base = JSON.parse(new Review(8, [2, 4]).serialize(source.sourceName));
  const changes = [
    data => { data.format = 'someone-elses-document'; },
    data => { data.version = 99; },
    data => { data.surprise = true; },
    data => { data.source.secret = 'extra field'; },
    data => { data.shots.pop(); data.shots[1].thumbnail = 'data:...'; },
    data => { data.shots = []; },
    data => { data.shots[0].start = 1; },
    data => { data.shots[1].start = '2'; },
    data => { data.shots[2].start = 1; },
    data => { data.shots[2].start = 2.0001; },
    data => { data.shots[2].start = 7.9998; },
    data => { data.shots[2].start = 10; },
    data => { data.shots[1].label = 2; },
    data => { data.shots[1] = null; },
    data => { delete data.source.duration; },
    data => { delete data.shots; },
  ];
  for (const change of changes) {
    const bad = structuredClone(base);
    change(bad);
    assert.throws(() => Review.restore(JSON.stringify(bad), source));
  }
  for (const bad of ['not JSON', 'null', '[]', '{}']) assert.throws(() => Review.restore(bad, source));
});
