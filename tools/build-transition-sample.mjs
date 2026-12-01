import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readVideoSamples } from './analyze.mjs';
import { encodeSamples } from '../lib/signature-file.mjs';
const base = new URL('../assets/', import.meta.url),
  file = new URL('signal-platform.webm', base);
const data = await readVideoSamples(fileURLToPath(file), 24);
const bytes = encodeSamples(data.samples, 24, data.duration);
await writeFile(new URL('signal-platform.fqs', base), bytes);
for (const [name, buffer] of [
  ['signal-platform.webm', await readFile(file)],
  ['signal-platform.fqs', bytes],
]) {
  console.log(createHash('sha256').update(buffer).digest('hex'), name);
}
