import test from 'node:test';
import assert from 'node:assert/strict';
import { buildShots, detectCuts, frameSignature, signatureDistance } from '../lib/analysis.mjs';

function raster(width, height, colorAt) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = (y * width + x) * 4;
      rgba.set(colorAt(x, y), pixel);
      rgba[pixel + 3] = 255;
    }
  }
  return rgba;
}

function solid(red, green = red, blue = red) {
  return frameSignature(new Uint8Array([red, green, blue, 255]), 1, 1);
}

const dark = solid(12, 17, 23);
const light = solid(210, 220, 225);
const red = solid(186, 42, 36);
const flash = solid(255);
const at = (time, signature) => ({ time, signature });

test('black, white and same-color frames calibrate the range across image sizes', () => {
  const black = solid(0);
  const white = solid(255);
  assert.equal(signatureDistance(black, white), 1);
  assert.equal(signatureDistance(white, black), 1);
  assert.equal(signatureDistance(white, white), 0);
  const largeWhite = frameSignature(raster(103, 37, () => [255, 255, 255]), 103, 37);
  assert.equal(signatureDistance(largeWhite, white), 0);
  assert.ok(signatureDistance(solid(99), solid(101)) < 0.04);
});

test('the same histogram can still describe a cut when the frame layout changes', () => {
  const leftWhite = raster(48, 24, x => x < 24 ? [255, 255, 255] : [0, 0, 0]);
  const rightWhite = raster(48, 24, x => x < 24 ? [0, 0, 0] : [255, 255, 255]);
  const left = frameSignature(leftWhite, 48, 24);
  const right = frameSignature(rightWhite, 48, 24);
  assert.ok(signatureDistance(left, right) > 0.6);
  assert.deepEqual(detectCuts([at(0, left), at(0.5, left), at(1, right), at(1.5, right)]), [1]);
});

test('cuts are placed at the first new sample with irregular frame timestamps', () => {
  const samples = [at(0, dark), at(0.43, dark), at(0.95, red), at(1.21, red),
    at(1.36, red), at(1.93, light), at(2.31, light)];
  assert.deepEqual(detectCuts(samples, { duration: 2.8 }), [0.95, 1.93]);
  assert.deepEqual(buildShots(detectCuts(samples), 2.8), [
    { start: 0, end: 0.95 }, { start: 0.95, end: 1.93 }, { start: 1.93, end: 2.8 },
  ]);
});

test('one flash inside a shot creates no boundaries and leaves a later real cut intact', () => {
  const samples = [dark, dark, dark, flash, dark, dark, red, red, red];
  assert.deepEqual(detectCuts(samples.map((sig, i) => at(i * 0.25, sig)), { minShot: 0 }), [1.5]);
  assert.deepEqual(detectCuts([at(0, dark), at(1, dark), at(2, flash)]), []);
});

test('an isolated flash just before a hard cut does not steal its boundary', () => {
  const samples = [dark, dark, dark, flash, red, red, red].map((sig, i) => at(i / 4, sig));
  assert.deepEqual(detectCuts(samples, { minShot: 0 }), [1]);
});

test('a gradually changing exposure does not accumulate into a false hard cut', () => {
  const samples = Array.from({ length: 50 }, (_, i) => at(i / 8, solid(20 + 4 * i)));
  assert.deepEqual(detectCuts(samples, { minShot: 0 }), []);
});

test('minimum duration checks the first, final and interior shots', () => {
  const samples = [
    at(0, dark), at(0.1, red), at(0.2, red), at(0.9, dark), at(1, dark), at(1.4, light), at(1.5, light),
  ];
  assert.deepEqual(detectCuts(samples, { duration: 1.8, minShot: 0.6 }), [0.9]);
  assert.deepEqual(detectCuts(samples, { duration: 1.8, minShot: 0 }), [0.1, 0.9, 1.4]);
  const decimal = [at(0, dark), at(0.9, red), at(1.1, red)];
  assert.deepEqual(detectCuts(decimal, { duration: 1.2, minShot: 0.3 }), [0.9]);
});

test('overlapping candidate cuts prefer the stronger persistent transition', () => {
  const samples = [at(0, dark), at(0.4, dark), at(1, red), at(1.1, red),
    at(1.3, light), at(1.5, light), at(2, light)];
  assert.deepEqual(detectCuts(samples, { duration: 3, minShot: 0.6 }), [1.3]);
});

test('tiny motion and compression-like pixel noise do not split a patterned shot', () => {
  function texture(i) {
    const data = raster(48, 24, (x, y) => {
      const ripple = 6 * Math.sin((x + i) / 7) + (x * 17 + y * 5 + i * 9) % 5;
      return [80 + ripple + x, 125 + ripple, 140 + ripple + y];
    });
    return frameSignature(data, 48, 24);
  }
  const samples = Array.from({ length: 32 }, (_, i) => at(i / 4, texture(i)));
  assert.deepEqual(detectCuts(samples), []);
});

test('buildShots is a gap-free partition independent of input order and duplicate marks', () => {
  const cuts = [3, -1, 3, NaN, 8, 5, 0, 1, Infinity, 4];
  const snapshot = cuts.slice();
  assert.deepEqual(buildShots(cuts, 5), [
    { start: 0, end: 1 }, { start: 1, end: 3 }, { start: 3, end: 4 }, { start: 4, end: 5 },
  ]);
  assert.deepEqual(cuts, snapshot);
  assert.deepEqual(buildShots([], 0), []);
  assert.deepEqual(buildShots([], 0.03), [{ start: 0, end: 0.03 }]);
});

test('malformed buffers, descriptors, out-of-order times and invalid settings are rejected', () => {
  assert.throws(() => frameSignature(new Uint8Array(4), 0, 1), RangeError);
  assert.throws(() => frameSignature(new Uint8Array(3), 1, 1), TypeError);
  assert.throws(() => signatureDistance([], dark), TypeError);
  assert.throws(() => detectCuts([at(1, red), at(1, dark)]), RangeError);
  assert.throws(() => detectCuts([at(3, red)], { duration: 2 }), RangeError);
  assert.throws(() => detectCuts([at(1, [1])]), TypeError);
  assert.throws(() => detectCuts([], { threshold: 1.01 }), RangeError);
  assert.throws(() => detectCuts([], { minShot: -1 }), RangeError);
  assert.throws(() => buildShots([], NaN), RangeError);
  assert.deepEqual(detectCuts([], { duration: 0 }), []);
});
