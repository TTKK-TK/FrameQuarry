#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { defaultTolerance, evaluateCuts } from '../lib/benchmark.mjs';
export { evaluateCuts };

const help = `Usage: node tools/benchmark.mjs [--tolerance SECONDS] expected.json predicted.json

Reads two arrays of cut times or JSON objects with a cuts array. Outputs a
JSON report on stdout. The tolerance (default 0.2 seconds) is inclusive.
Each event is paired at most once. See docs/BENCHMARK.md for the method.
`;

async function readTimeline(path) {
  const bytes = await readFile(path);
  // Windows PowerShell 5 writes UTF-16LE with BOM when stdout is redirected.
  const text = bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString('utf16le') : bytes.toString('utf8');
  let data;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/u, ''));
  } catch (error) {
    throw new Error(`Could not read JSON in ${path}: ${error.message}`);
  }
  if (Array.isArray(data)) return data;
  if (!Array.isArray(data?.cuts)) throw new TypeError(`${path} needs an array or an object with a cuts array.`);
  return data.cuts;
}

export async function benchmark(argv) {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true, options: {
      help: { type: 'boolean', short: 'h' },
      tolerance: { type: 'string', default: String(defaultTolerance) },
    },
  });
  if (values.help) return help;
  if (positionals.length !== 2) throw new Error('Supply expected.json and predicted.json. Use --help for usage.');
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(values.tolerance)) {
    throw new Error('--tolerance must be a non-negative number in seconds.');
  }
  const [expected, predicted] = await Promise.all(positionals.map(readTimeline));
  const report = evaluateCuts(expected, predicted, { tolerance: Number(values.tolerance) });
  return JSON.stringify(report, null, 2) + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.stdout.write(await benchmark(process.argv.slice(2)));
  } catch (error) {
    process.stderr.write(`framequarry benchmark: ${error.message}\n`);
    process.exitCode = 1;
  }
}
