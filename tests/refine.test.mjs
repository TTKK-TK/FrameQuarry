import assert from 'node:assert/strict';
import test from 'node:test';
import { frameSignature } from '../lib/analysis.mjs';
import { refineCutTimes, refineFromSignatures } from '../lib/refine.mjs';

const color = value => frameSignature(Uint8Array.of(value, value, value, 255), 1, 1);
const dark = color(20), light = color(220);

function samples(times, read) {
  return times.map(time => ({ time, signature: read(time) }));
}

const switchAt = time => time < 0.68 ? dark : light;
const coarse = samples([0, 0.25, 0.5, 0.75, 1, 1.25], switchAt);
const options = { samples: coarse, cuts: [0.75], duration: 1.5, precision: 0.01 };

test('brackets a stable hard cut within precision and reports confirmed new-side time', async () => {
  const probes = [], progress = [];
  const result = await refineFromSignatures({ ...options, onProgress: p => progress.push(p) }, time => {
    probes.push(time); return switchAt(time);
  });
  assert.deepEqual(progress, [0, 1]);
  assert.ok(result[0] >= 0.68 && result[0] - 0.68 <= 0.01);
  assert.ok(probes.length <= 2 + Math.ceil(Math.log2(0.25 / 0.01)));
  assert.deepEqual(options.cuts, [0.75]);
});

test('precision has a bounded worst-case number of seeks regardless of requested accuracy', async () => {
  let probes = 0;
  const refined = await refineFromSignatures({ ...options, precision: 1e-20 }, time => {
    probes++; return switchAt(time);
  });
  assert.equal(probes, 11);
  assert.ok(refined[0] >= 0.68 && refined[0] < 0.681);
});

test('manual unaligned cuts and unsupported endpoints are preserved without decoding', async () => {
  const noDecode = () => assert.fail('unrefinable cuts must not request frames');
  assert.deepEqual(await refineFromSignatures({ ...options, cuts: [0.03, 0.25, 0.48, 1.25] }, noDecode), [0.03, 0.25, 0.48, 1.25]);
  assert.deepEqual(await refineFromSignatures({ ...options, precision: 0.25 }, noDecode), [0.75]);
  assert.deepEqual(await refineFromSignatures({ ...options, samples: [] }, noDecode), [0.75]);
  assert.deepEqual(await refineCutTimes('unopened.webm', { ...options, cuts: [] }), []);
});

test('a refinement never crosses an existing manual cut', async () => {
  const refined = await refineFromSignatures({ ...options, cuts: [0.72, 0.75] }, switchAt);
  assert.deepEqual(refined, [0.72, 0.75]);
});

test('near-tied blend frames or mismatched decoded anchors keep the original boundary', async () => {
  const half = color(120);
  const blend = time => time === 0.625 ? half : switchAt(time);
  assert.deepEqual(await refineFromSignatures(options, blend), [0.75]);
  assert.deepEqual(await refineFromSignatures(options, () => light), [0.75]);
});

test('unstable shot neighbors and very sparse sampling are not refinable', async () => {
  const noDecode = () => assert.fail('unreliable windows must not request frames');
  const unstable = coarse.map(s => ({ ...s }));
  unstable[4].signature = dark;
  assert.deepEqual(await refineFromSignatures({ ...options, samples: unstable }, noDecode), [0.75]);
  const sparse = samples([0, 3, 6, 9, 12], t => t < 5 ? dark : light);
  assert.deepEqual(await refineFromSignatures({ samples: sparse, cuts: [6], duration: 14 }, noDecode), [6]);
});

test('abort before or during probing rejects promptly with AbortError', async () => {
  const pre = AbortSignal.abort();
  await assert.rejects(refineCutTimes('unused.webm', { ...options, signal: pre }), { name: 'AbortError' });
  const controller = new AbortController();
  let count = 0;
  await assert.rejects(refineFromSignatures({ ...options, signal: controller.signal }, time => {
    if (++count === 3) controller.abort();
    return switchAt(time);
  }), { name: 'AbortError' });
  assert.equal(count, 3);
});

test('invalid timeline parameters fail before a media request', async () => {
  const noDecode = () => assert.fail('unexpected decode');
  for (const bad of [{ duration: -1 }, { cuts: [1, 0.5] }, { cuts: [0] }, { cuts: [1.5] },
    { precision: 0 }, { samples: [coarse[1], coarse[0]] }, { samples: [{ time: 0, signature: [] }] }]) {
    await assert.rejects(refineFromSignatures({ ...options, ...bad }, noDecode));
  }
});
