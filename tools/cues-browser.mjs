import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeWav } from '../cues/wav.mjs';
import { Review } from '../lib/review.mjs';

const project = fileURLToPath(new URL('../', import.meta.url)),
  captures = process.env.FRAMEQUARRY_SCREENSHOT_DIR;
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
let browser, server;
async function address() {
  if (process.env.FRAMEQUARRY_TEST_URL) return process.env.FRAMEQUARRY_TEST_URL;
  server = spawn(process.execPath, ['tools/serve.mjs'], {
    cwd: project,
    env: { ...process.env, PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const [line] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(10000) });
  return String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
}
async function ready(page) {
  await page.waitForFunction(
    () =>
      document.querySelector('#audioMeta').textContent.includes('19 个检测起音') &&
      !document.querySelector('#preview').disabled,
  );
}
async function propose(page) {
  await page.locator('#preview').click();
  await page.waitForFunction(() => !document.querySelector('#preview').disabled);
}
async function download(page, type) {
  await page.locator('#format').selectOption(type);
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#save').click()]);
  assert.equal(
    file.suggestedFilename(),
    'framequarry-cues.' + (type === 'review' ? 'framequarry.json' : type),
  );
  assert.equal(await file.failure(), null);
  return readFile(await file.path(), 'utf8');
}
async function upload(page, selector, name, bytes, mimeType) {
  await page.locator(selector).setInputFiles({ name, mimeType, buffer: Buffer.from(bytes) });
}
try {
  const url = await address(),
    origin = new URL(url).origin,
    errors = [],
    unexpected = [];
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.BROWSER_BIN || undefined,
  });
  const context = await browser.newContext({
    viewport: { width: 1310, height: 940 },
    acceptDownloads: true,
  });
  context.on('request', (r) => {
    if (
      /^https?:/.test(r.url()) &&
      (new URL(r.url()).origin !== origin || r.method() !== 'GET' || r.url().includes('private-test'))
    )
      unexpected.push(r.method() + ' ' + r.url());
  });
  const p = await context.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(url);
  await p.getByRole('link', { name: /剪点对拍/ }).click();
  await ready(p);
  assert.equal(await p.locator('#save').isDisabled(), true);
  await propose(p);
  assert.match(await p.locator('#matchCount').innerText(), /3 \/ 3/);
  assert.equal(await p.locator('#save').isDisabled(), true);
  await p.locator('#rows button').first().click();
  await p.waitForFunction(
    () =>
      Math.abs(document.querySelector('#audio').currentTime - 74 / 24) < 0.05 &&
      Math.abs(document.querySelector('#film').currentTime - 74 / 24) < 0.15,
  );
  await p.locator('#audio').evaluate((a) => a.play());
  await p.waitForFunction(
    () => document.querySelector('#audio').currentTime > 3.35 && !document.querySelector('#film').paused,
  );
  await p.locator('#audio').evaluate((a) => a.pause());
  await p.waitForFunction(() => document.querySelector('#film').paused);
  await p.locator('#rows button').first().click();
  if (captures) {
    await mkdir(captures, { recursive: true });
    await p.evaluate(() => scrollTo(0, 0));
    await p.mouse.move(0, 0);
    await p.screenshot({ path: join(captures, 'cues.png'), animations: 'disabled' });
  }
  await p.locator('#apply').click();
  const json = JSON.parse(await download(p, 'json'));
  assert.deepEqual(
    json.cuts.map((v) => Math.round(v * 24)),
    [74, 154, 231],
  );
  assert.equal(json.shots[3].end, 13);
  assert.equal(json.shots[0].label, 'Alpine ember');
  const reviewText = await download(p, 'review');
  const restored = Review.restore(reviewText, { sourceName: 'demo.webm', duration: 13 });
  assert.deepEqual(restored.shots, json.shots);
  const workbench = await context.newPage();
  workbench.on('pageerror', (e) => errors.push(e.message));
  await workbench.goto(url);
  await workbench.waitForFunction(() => document.querySelectorAll('#cards .card').length === 4);
  await upload(workbench, '#reviewInput', 'revised.framequarry.json', reviewText, 'application/json');
  await workbench.waitForFunction(() => document.body.innerText.includes('已恢复审片记录。'));
  assert.equal(await workbench.locator('#cards input').first().inputValue(), 'Alpine ember');
  assert.match(await workbench.locator('#cards').innerText(), /00:03\.083/);
  await workbench.close();
  assert.match(await download(p, 'csv'), /Alpine ember/);
  assert.match(await download(p, 'edl'), /00:00:03:02/);
  const timeline = JSON.parse(await download(p, 'otio'));
  assert.deepEqual(
    timeline.tracks.children[0].children.map((c) => c.source_range.duration.value),
    [74, 80, 77, 81],
  );
  await p.locator('#tolerance').fill('40');
  await propose(p);
  assert.match(await p.locator('#matchCount').innerText(), /0 \/ 3/);
  await p.locator('#minimum').fill('5000');
  await propose(p);
  assert.equal(await p.locator('#apply').isDisabled(), true);
  assert.match(await p.locator('#status').innerText(), /安全组合/);
  await p.locator('#minimum').fill('100');
  await p.locator('#tolerance').fill('160');
  const sr = 12000,
    signal = new Float32Array(sr);
  for (const t of [0.24, 0.78])
    for (let i = 0; i < 300; i++) signal[t * sr + i] = 0.5 * Math.exp(-i / 50) * Math.sin(i * 0.87);
  await upload(
    p,
    '#wavFile',
    'private-test-' + 'a'.repeat(125) + '.wav',
    encodeWav([signal], sr),
    'audio/wav',
  );
  await p.waitForFunction(() =>
    document.querySelector('#audioMeta').textContent.includes('2 个检测起音'),
  );
  await upload(
    p,
    '#cutFile',
    'private-test-cuts.json',
    JSON.stringify([0.23, 0.79]),
    'application/json',
  );
  await p.waitForFunction(() =>
    document.querySelector('#reportMeta').textContent.includes('沿用当前音轨'),
  );
  assert.equal(await p.locator('#screen').isVisible(), false);
  await propose(p);
  await p.locator('#apply').click();
  const revised = JSON.parse(await download(p, 'json'));
  assert.equal(revised.duration, 1);
  assert.equal(revised.fps, null);
  assert.equal(revised.alignment.filter((r) => r.onset !== null).length, 2);
  await p.locator('#format').selectOption('edl');
  await p.locator('#save').click();
  assert.match(await p.locator('#status').innerText(), /需要帧率/);
  await upload(p, '#cutFile', 'broken.json', '{"cuts":[2,1],"duration":4}', 'application/json');
  await p.waitForFunction(() => document.querySelector('#status').textContent.includes('剪点读取失败'));
  assert.deepEqual(JSON.parse(await download(p, 'json')), revised);
  await upload(p, '#wavFile', 'broken.wav', 'bad', 'audio/wav');
  await p.waitForFunction(() => document.querySelector('#status').textContent.includes('音轨读取失败'));
  assert.equal(await p.locator('#apply').isDisabled(), true);
  assert.equal(await p.locator('#save').isEnabled(), true);
  for (const width of [390, 320]) {
    await p.setViewportSize({ width, height: 844 });
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  }
  await p.locator('#reset').click();
  assert.equal(await p.locator('#save').isDisabled(), true);
  await p.locator('#offline').click();
  await p.waitForFunction(() => !!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await p.reload();
  await ready(p);
  await propose(p);
  assert.match(await p.locator('#matchCount').innerText(), /3 \/ 3/);
  const range = await p.evaluate(async () => {
    const r = await fetch('../assets/horizon-guide.wav', { headers: { Range: 'bytes=0-3' } });
    return [r.status, await r.text(), r.headers.get('Content-Type')];
  });
  assert.equal(range[0], 206);
  assert.equal(range[1], 'RIFF');
  assert.match(range[2], /audio\/wav/);
  assert.deepEqual(errors, []);
  assert.deepEqual(unexpected, []);
  console.log(
    'PASS audio/video sync, 19 measured onsets, frame-accurate preview and five exports, local file errors, mobile layouts and offline WAV range read.',
  );
} finally {
  try {
    await browser?.close();
  } finally {
    server?.kill();
  }
}
