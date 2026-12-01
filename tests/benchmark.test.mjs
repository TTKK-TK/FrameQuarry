import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { benchmark, evaluateCuts } from '../tools/benchmark.mjs';

test('a duplicate prediction is extra; nearest matching wins independent of input ordering', () => {
  const result = evaluateCuts([5, 1], [5.1, 1.1, 5, 5], { tolerance: 0.1 });
  assert.equal(result.truePositives, 2);
  assert.equal(result.falseNegatives, 0);
  assert.equal(result.falsePositives, 2);
  assert.deepEqual(result.matches.map(({ expected, predicted }) => [expected, predicted]), [[1, 1.1], [5, 5]]);
  assert.deepEqual(result.extra, [5, 5.1]);
  assert.equal(result.medianAbsoluteErrorSeconds, 0.05);
  assert.equal(result.maxAbsoluteErrorSeconds, 0.1);
});

test('overlapping windows prioritize number of matches ahead of individual nearest matches', () => {
  // Taking 1.1 for the first reference would leave 1.2 without a partner.
  const report = evaluateCuts([1, 1.2], [0.8, 1.1], { tolerance: 0.2 });
  assert.deepEqual(report.matches.map(pair => pair.predicted), [0.8, 1.1]);
  assert.equal(report.medianAbsoluteErrorSeconds, 0.15);
  assert.equal(report.maxAbsoluteErrorSeconds, 0.2);
});

test('microsecond rounding, inclusive tolerance, and half-microsecond medians are explicit', () => {
  const report = evaluateCuts([1, 2], [1.1000005, 2.1], { tolerance: 0.100001 });
  assert.equal(report.truePositives, 2);
  assert.equal(report.medianAbsoluteErrorSeconds, 0.1000005);
  assert.equal(report.maxAbsoluteErrorSeconds, 0.100001);
  assert.deepEqual(evaluateCuts([.1], [.3], { tolerance: .2 }).matches[0],
    { expected: .1, predicted: .3, absoluteErrorSeconds: .2 });
  assert.equal(evaluateCuts([.1], [.300001], { tolerance: .2 }).truePositives, 0);
  assert.equal(evaluateCuts([1.0000004], [1], { tolerance: 0 }).truePositives, 1);
  assert.equal(evaluateCuts([5e-7], [1e-6], { tolerance: 0 }).truePositives, 1);
});

test('empty and unmatched cases report explicit counts and null timing statistics', () => {
  for (const [expected, predicted] of [[[], []], [[1], []], [[], [2]], [[1], [2]]]) {
    const result = evaluateCuts(expected, predicted);
    assert.equal(result.truePositives, 0);
    assert.deepEqual(result.missed, expected);
    assert.deepEqual(result.extra, predicted);
    assert.equal(result.falseNegatives, expected.length);
    assert.equal(result.falsePositives, predicted.length);
    assert.equal(result.medianAbsoluteErrorSeconds, null);
    assert.equal(result.maxAbsoluteErrorSeconds, null);
  }
});

test('the matching objective agrees with exhaustive assignments on small overlapping lists', () => {
  function oracle(reference, predictions, tolerance) {
    let bestCount = 0;
    let bestCost = 0;
    function visit(i, used, count, cost) {
      if (i === reference.length) {
        if (count > bestCount || (count === bestCount && cost < bestCost)) {
          bestCount = count;
          bestCost = cost;
        }
        return;
      }
      visit(i + 1, used, count, cost);
      for (let j = 0; j < predictions.length; j++) {
        const distance = Math.abs(reference[i] - predictions[j]);
        if (!(used & (1 << j)) && distance <= tolerance) {
          visit(i + 1, used | (1 << j), count + 1, cost + distance);
        }
      }
    }
    visit(0, 0, 0, 0);
    return [bestCount, bestCost];
  }
  let seed = 58;
  function draw() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return Math.floor((seed / 0x100000000) * 6);
  }
  for (let i = 0; i < 200; i++) {
    const reference = Array.from({ length: draw() }, draw);
    const predictions = Array.from({ length: draw() }, draw);
    const tolerance = draw() % 3;
    const result = evaluateCuts(reference, predictions, { tolerance });
    const cost = result.matches.reduce((sum, pair) => sum + pair.absoluteErrorSeconds, 0);
    assert.deepEqual([result.truePositives, cost], oracle(reference, predictions, tolerance));
  }
});

test('CLI accepts arrays, objects and shell BOMs and leaves input files unmodified', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'framequarry-benchmark-'));
  try {
    const file = join(dir, 'prediction.json');
    const original = Buffer.from('\uFEFF[3,6.6,9.6]', 'utf16le');
    await writeFile(file, original);
    const source = fileURLToPath(new URL('../assets/demo.json', import.meta.url));
    const report = JSON.parse(await benchmark([source, file, '--tolerance', '0.1']));
    assert.deepEqual([report.truePositives, report.falsePositives, report.falseNegatives], [3, 0, 0]);
    assert.equal(report.medianAbsoluteErrorSeconds, 0.1);
    assert.deepEqual(await readFile(file), original);
    const cli = fileURLToPath(new URL('../tools/benchmark.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [cli, source, file, '--tolerance=0.05'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.deepEqual(JSON.parse(result.stdout).missed, [6.5, 9.5]);
    await writeFile(file, '{"cuts":"wrong"}', 'utf8');
    await assert.rejects(benchmark([source, file]), /cuts array/);
    await writeFile(file, '{', 'utf8');
    const bad = spawnSync(process.execPath, [cli, source, file], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.equal(bad.stdout, '');
    assert.match(bad.stderr, /Could not read JSON/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('malformed, infinite, negative and nonnumeric timestamps are rejected', async () => {
  for (const time of [NaN, Infinity, -1, '1', null, 1e100]) {
    assert.throws(() => evaluateCuts([time], []), /expected\[0\]/);
  }
  assert.throws(() => evaluateCuts([], {}, {}), /predicted/);
  assert.throws(() => evaluateCuts([], [], { tolerance: -1 }), /tolerance/);
  assert.match(await benchmark(['--help']), /--tolerance/);
  await assert.rejects(benchmark([]), /Supply expected/);
  await assert.rejects(benchmark(['a', 'b', '--tolerance=apple']), /--tolerance/);
});
