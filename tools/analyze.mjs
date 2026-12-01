#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify, stripVTControlCharacters } from 'node:util';
import { buildShots, detectCuts, frameSignature } from '../lib/analysis.mjs';
import { toCSV, toEDL, toOTIO, toSRT } from '../lib/exports.mjs';

const run = promisify(execFile);
const width = 96;
const height = 54;
const frameBytes = width * height * 4;
const maxSamples = 150_000;
const formats = ['json', 'csv', 'srt', 'edl', 'otio'];
const usage = `Usage: node tools/analyze.mjs [options] [--] <local-video>

  --format       json, csv, srt, edl, or otio (default: json)
  --threshold    minimum visual change, 0–1 (default: 0.25)
  --sample-rate  samples per second, 0.01–60 (default: 5)
  --min-shot     minimum shot duration in seconds (default: 0.6)
  --fps          export timebase in fps, e.g. 24 or 30000/1001 (default: 24)
  -h, --help     show this help

Reports go to stdout; diagnostics go to stderr. Use FFMPEG_BIN and
FFPROBE_BIN to select executables outside your PATH.
`;

function number(text, option, lower, upper = Infinity) {
  const decimal = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  const value = Number(text);
  if (!decimal.test(text) || !Number.isFinite(value) || value < lower || value > upper) {
    throw new Error(`Invalid --${option} value: ${text}`);
  }
  return value;
}

function frameRate(text) {
  const parts = text.split('/');
  if (parts.length > 2 || parts.some(part => !part)) throw new Error('Invalid --fps');
  const fps = number(parts[0], 'fps', 0) / number(parts[1] ?? '1', 'fps', 0);
  if (!Number.isFinite(fps) || fps <= 0 || fps > 1000) throw new Error('--fps must be above 0 and at most 1000');
  return fps;
}

function parse(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      format: { type: 'string', default: 'json' },
      threshold: { type: 'string', default: '0.25' },
      'sample-rate': { type: 'string', default: '5' },
      'min-shot': { type: 'string', default: '0.6' },
      fps: { type: 'string', default: '24' },
    },
  });
  if (values.help) return { help: true };
  if (positionals.length !== 1) throw new Error('Supply one local video path. Use --help for examples.');
  if (!formats.includes(values.format)) throw new Error(`--format must be one of: ${formats.join(', ')}`);
  const fps = frameRate(values.fps);
  if (values.format === 'edl' && (!Number.isInteger(fps) || fps > 99)) {
    throw new Error('Non-drop EDL needs an integer --fps from 1 through 99.');
  }
  return {
    file: resolve(positionals[0]),
    format: values.format,
    threshold: number(values.threshold, 'threshold', 0, 1),
    minShot: number(values['min-shot'], 'min-shot', 0),
    sampleRate: number(values['sample-rate'], 'sample-rate', 0.01, 60),
    fps,
  };
}

function humanError(tool, error) {
  if (error.code === 'ENOENT') return new Error(`${tool} not found. Set ${tool.toUpperCase()}_BIN or add it to PATH.`);
  const message = stripVTControlCharacters(String(error.stderr || error.message || error)).trim();
  return new Error(`${tool}: ${message.slice(-1400)}`);
}

function taggedDuration(tag) {
  const parts = /^(\d+):(\d\d):(\d\d(?:\.\d+)?)$/.exec(tag);
  return parts ? Number(parts[1]) * 3600 + Number(parts[2]) * 60 + Number(parts[3]) : NaN;
}

async function probe(file, binary) {
  let output;
  try {
    ({ stdout: output } = await run(binary, ['-v', 'error', '-protocol_whitelist', 'file,pipe',
      '-select_streams', 'V:0', '-show_entries', 'stream=duration,start_time:stream_tags=DURATION:format=duration',
      '-of', 'json', '-i', file], { windowsHide: true, maxBuffer: 256 * 1024 }));
  } catch (error) {
    throw humanError('ffprobe', error);
  }
  const { streams, format } = JSON.parse(output);
  const video = streams?.[0];
  if (!video) throw new Error('No video stream in this file.');
  // Matroska commonly supplies its video end timestamp as a DURATION tag.
  const tagged = taggedDuration(video.tags?.DURATION) - (Number(video.start_time) || 0);
  const duration = [Number(video.duration), tagged, Number(format?.duration)].find(n => Number.isFinite(n) && n > 0);
  if (duration === undefined) throw new Error('A finite video duration could not be read.');
  return duration;
}

function budgetError() {
  return new Error(`This file would exceed ${maxSamples} samples. Lower --sample-rate or analyze a shorter clip.`);
}

async function sample(file, duration, sampleRate, binary) {
  if (Math.ceil(duration * sampleRate) > maxSamples) throw budgetError();
  // Rounding upward assigns an input picture to its first eligible grid time.
  // eof_action=pass preserves an initial/final partial sample for short clips.
  const filter = `setpts=PTS-STARTPTS,fps=${sampleRate}:start_time=0:round=up:eof_action=pass,scale=${width}:${height}:flags=area`;
  const child = spawn(binary, ['-nostdin', '-hide_banner', '-loglevel', 'error',
    '-protocol_whitelist', 'file,pipe', '-i', file, '-map', '0:V:0', '-an', '-sn', '-dn',
    '-vf', filter, '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1'],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const completion = new Promise(resolveResult => {
    child.once('error', error => resolveResult({ error }));
    child.once('close', (code, signal) => resolveResult({ code, signal }));
  });
  let diagnostic = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', text => { diagnostic = (diagnostic + text).slice(-4096); });
  const samples = [];
  const frame = Buffer.allocUnsafe(frameBytes);
  let filled = 0;
  let frameIndex = 0;
  try {
    for await (const chunk of child.stdout) {
      let at = 0;
      while (at < chunk.length) {
        const copied = chunk.copy(frame, filled, at, at + Math.min(frameBytes - filled, chunk.length - at));
        at += copied;
        filled += copied;
        if (filled === frameBytes) {
          const time = frameIndex++ / sampleRate;
          if (time < duration) {
            if (samples.length >= maxSamples) throw budgetError();
            samples.push({ time, signature: frameSignature(frame, width, height) });
          } else if (time > duration + 1 / sampleRate) {
            throw new Error('Decoded video runs beyond its reported duration.');
          }
          filled = 0;
        }
      }
    }
    const { error, code, signal } = await completion;
    if (error) throw humanError('ffmpeg', error);
    if (code !== 0) throw humanError('ffmpeg', diagnostic.trim() || `decoder exited with ${signal || code}`);
    if (filled || !samples.length) throw new Error('Decoder returned no complete video or a truncated frame.');
    return samples;
  } finally {
    if (child.exitCode === null && child.signalCode === null && child.pid) child.kill();
    await completion;
  }
}

/** Decode the sampled signatures once for both hard cuts and gradual transitions. */
export async function readVideoSamples(file, sampleRate, env = process.env) {
  if (!Number.isFinite(sampleRate) || sampleRate < 0.01 || sampleRate > 60) throw RangeError('Sample rate must be 0.01–60 Hz.');
  if (!(await stat(file)).isFile()) throw new Error('Input must be a regular local video file.');
  const duration = await probe(file, env.FFPROBE_BIN || 'ffprobe');
  return { duration, samples:await sample(file, duration, sampleRate, env.FFMPEG_BIN || 'ffmpeg') };
}

export async function analyze(argv, env = process.env) {
  const options = parse(argv);
  if (options.help) return usage;
  const { file, threshold, minShot, sampleRate, fps, format } = options;
  const {duration,samples}=await readVideoSamples(file,sampleRate,env);
  const cuts = detectCuts(samples, { duration, threshold, minShot });
  const shots = buildShots(cuts, duration);
  const source = basename(file);
  switch (format) {
    case 'csv': return toCSV(shots);
    case 'srt': return toSRT(shots);
    case 'edl': return toEDL(shots, { title: source, source, fps });
    case 'otio': return toOTIO(shots, { title: source, source: encodeURIComponent(source), fps });
    default:
      return JSON.stringify({ source, duration, sampleRate, threshold, minShot, fps, cuts, shots }, null, 2) + '\n';
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.stdout.write(await analyze(process.argv.slice(2)));
  } catch (error) {
    process.stderr.write(`framequarry: ${error.message}\n`);
    process.exitCode = 1;
  }
}
