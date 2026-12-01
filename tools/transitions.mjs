import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readVideoSamples } from './analyze.mjs';
import { detectCuts } from '../lib/analysis.mjs';
import { gradualCandidates } from '../lib/gradual.mjs';

const usage =
  'Usage: node tools/transitions.mjs VIDEO [--sample-rate 12] [--min-shot .6] [--threshold .25]\n';
export async function transitions(argv, env = process.env) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      'sample-rate': { type: 'string', default: '12' },
      'min-shot': { type: 'string', default: '.6' },
      threshold: { type: 'string', default: '.25' },
    },
  });
  if (values.help) return usage;
  if (positionals.length !== 1) throw Error(usage.trim());
  const sampleRate = Number(values['sample-rate']),
    minShot = Number(values['min-shot']),
    threshold = Number(values.threshold);
  if (!Number.isFinite(sampleRate) || sampleRate < 2 || sampleRate > 60)
    throw RangeError('Use a sample rate from 2 to 60 Hz.');
  if (
    !Number.isFinite(threshold) ||
    threshold < 0 ||
    threshold > 1 ||
    !Number.isFinite(minShot) ||
    minShot < 0
  )
    throw RangeError('Invalid hard-cut settings.');
  const { duration, samples } = await readVideoSamples(resolve(positionals[0]), sampleRate, env);
  return (
    JSON.stringify(
      {
        duration,
        sampleRate,
        threshold,
        minShot,
        sampleCount: samples.length,
        cuts: detectCuts(samples, { duration, threshold, minShot }),
        gradual: gradualCandidates(samples),
      },
      null,
      2
    ) + '\n'
  );
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    process.stdout.write(await transitions(process.argv.slice(2)));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
