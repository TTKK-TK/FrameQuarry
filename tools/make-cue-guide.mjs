import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { encodeWav } from '../cues/wav.mjs';

// Frame-authored score for Four Horizons (24 non-drop frames per second).
// These marks are authored inputs. No boundary from the detector enters them.
const score = [
  [12, 'rim'],
  [28, 'wood'],
  [47, 'sand'],
  [61, 'rim'],
  [74, 'accent'],
  [91, 'wood'],
  [108, 'rim'],
  [125, 'sand'],
  [140, 'wood'],
  [154, 'accent'],
  [170, 'rim'],
  [188, 'wood'],
  [204, 'sand'],
  [216, 'rim'],
  [231, 'accent'],
  [247, 'wood'],
  [265, 'rim'],
  [283, 'sand'],
  [301, 'wood'],
];
const sr = 12000,
  fps = 24,
  duration = 13,
  tau = 2 * Math.PI;
export function makeGuide() {
  const channel = new Float32Array(sr * duration);
  let rng = 0x69b85e31;
  const rand = () => {
    rng ^= rng << 13;
    rng ^= rng >>> 17;
    rng ^= rng << 5;
    return (rng >>> 0) / 2147483648 - 1;
  };
  for (const [frame, voice] of score) {
    const first = (frame * sr) / fps;
    for (let j = 0; j < sr * 0.3; j++) {
      const t = j / sr,
        e = 1 - Math.exp(-t * 2100),
        h = rand();
      const rim = 0.38 * Math.exp(-54 * t) * (Math.sin(tau * 870 * t) + 0.45 * Math.sin(tau * 1297 * t));
      const wood = 0.46 * Math.exp(-36 * t) * (Math.sin(tau * 356 * t) + 0.24 * Math.sin(tau * 715 * t));
      const sand = 0.43 * Math.exp(-49 * t) * h;
      const kick = 0.47 * Math.exp(-17 * t) * Math.sin(tau * (61 * t + 1.4 * (1 - Math.exp(-45 * t))));
      const value =
        voice === 'rim'
          ? rim + 0.16 * sand
          : voice === 'wood'
            ? wood + 0.2 * sand
            : voice === 'sand'
              ? sand
              : kick + 0.66 * rim + 0.5 * sand;
      channel[first + j] += e * value * Math.min(1, (sr * 0.3 - j) / 120);
    }
  }
  return {
    wav: encodeWav([channel], sr),
    metadata: {
      title: 'Slate Steps',
      pairedFilm: 'Four Horizons',
      fps,
      duration,
      sampleRate: sr,
      accentFrames: score.filter((x) => x[1] === 'accent').map((x) => x[0]),
      otherHitFrames: score.filter((x) => x[1] !== 'accent').map((x) => x[0]),
      score: score.map(([frame, instrument]) => ({ frame, instrument })),
    },
  };
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 2 && args[0] === '--out' && args[1]))
    throw Error('Usage: node tools/make-cue-guide.mjs [--out DIRECTORY]');
  const dir = args.length ? resolve(args[1]) : fileURLToPath(new URL('../assets/', import.meta.url));
  await mkdir(dir, { recursive: true });
  const { wav, metadata } = makeGuide();
  await writeFile(resolve(dir, 'horizon-guide.wav'), wav);
  await writeFile(resolve(dir, 'horizon-guide.json'), JSON.stringify(metadata, null, 2) + '\n');
}
