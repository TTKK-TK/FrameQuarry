import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { decodeCutFile, readCutList, reportRows } from '../compare/compare.mjs';
import { evaluateCuts } from '../lib/benchmark.mjs';
import { Review } from '../lib/review.mjs';
import { evaluateCuts as cliEvaluate } from '../tools/benchmark.mjs';

test('CLI and browser share the identical one-to-one evaluator', () => {
  assert.equal(cliEvaluate, evaluateCuts);
  const a = readCutList([3, 6.5, 9.5]);
  const b = readCutList({ source: 'sample.webm', duration: 13, cuts: [3, 6.6, 9.6] });
  const report = evaluateCuts(a.cuts, b.cuts, { tolerance: 0.1 });
  assert.deepEqual([report.truePositives, report.falsePositives, report.falseNegatives], [3, 0, 0]);
  assert.equal(report.medianAbsoluteErrorSeconds, 0.1);
  assert.equal(report.maxAbsoluteErrorSeconds, 0.1);
});

test('review imports omit the leading shot at zero, including a clip with no cuts', () => {
  const review = new Review(13, [3, 6.5, 9.5]);
  review.rename(1, 'Dunes');
  assert.deepEqual(readCutList(JSON.parse(review.serialize('horizons.webm'))), { cuts: [3, 6.5, 9.5], duration: 13 });
  assert.deepEqual(readCutList(JSON.parse(new Review(4).serialize('one.mp4'))), { cuts: [], duration: 4 });
  const invalid = JSON.parse(review.serialize('horizons.webm'));
  invalid.shots[0].start = 1;
  assert.throws(() => readCutList(invalid));
});

test('UTF-8, UTF-16LE and UTF-16BE source JSON decode to the same event list', () => {
  const json = '[1.2,3.4]';
  const le = Buffer.from('\uFEFF' + json, 'utf16le');
  const be = Buffer.from(le).swap16();
  for (const bytes of [Buffer.from(json), Buffer.from('\uFEFF' + json), le, be]) {
    assert.deepEqual(decodeCutFile(bytes), { cuts: [1.2, 3.4], duration: null });
  }
  assert.throws(() => decodeCutFile(Buffer.from('nope')));
  assert.throws(() => decodeCutFile(Uint8Array.of(0xff, 0xfe, 0x42)));
});

test('invalid values and resource caps are rejected before dispatching a worker', () => {
  for (const bad of [null, false, { unknown: [] }, { cuts: {} }, [null], ['1'], [NaN], [-1], [1e20],
    { duration: -1, cuts: [] }, { duration: 2, cuts: [3] }, new Array(50_001).fill(1)]) {
    assert.throws(() => readCutList(bad));
  }
  assert.throws(() => decodeCutFile(new Uint8Array(8 * 1024 * 1024 + 1)));
});

test('table rows preserve duplicates, missed and extra results and signed timing errors', () => {
  const report = evaluateCuts([1, 2, 5], [0.95, 2.1, 2.1, 8], { tolerance: 0.1 });
  assert.deepEqual(reportRows(report), [
    { kind: 'match', expected: 1, predicted: 0.95, deltaMs: -50 },
    { kind: 'match', expected: 2, predicted: 2.1, deltaMs: 100 },
    { kind: 'extra', expected: null, predicted: 2.1, deltaMs: null },
    { kind: 'missed', expected: 5, predicted: null, deltaMs: null },
    { kind: 'extra', expected: null, predicted: 8, deltaMs: null },
  ]);
});

// Optional live check. Set FRAMEQUARRY_COMPARISON_URL to a served comparison
// page (compare/index.html); reuse PLAYWRIGHT_MODULE and BROWSER_BIN from the
// main UI smoke runner when an external developer runtime supplies the browser.
if (process.env.FRAMEQUARRY_COMPARISON_URL) test('live browser compares uploads, tolerance and exported contents', async () => {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN || undefined, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1320, height: 900 }, acceptDownloads: true });
    const errors = [];
    const uploads = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', request => { if (request.method() !== 'GET') uploads.push(request.url()); });
    await page.goto(process.env.FRAMEQUARRY_COMPARISON_URL);
    async function counts(matches, extra, missed) {
      await page.waitForFunction(want => !document.querySelector('#report').disabled &&
        ['matchedCount', 'extraCount', 'missedCount'].every((id, i) =>
          Number(document.getElementById(id).textContent) === want[i]), [matches, extra, missed]);
    }
    async function setFile(button, name, obj) {
      const chooser = page.waitForEvent('filechooser');
      await page.locator('#' + button).click();
      await (await chooser).setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(obj)) });
    }
    await counts(3, 0, 0);
    assert.equal(await page.locator('#medianError').textContent(), '100 ms');
    await page.locator('#tolerance').fill('50');
    await counts(1, 2, 2);
    await page.locator('#statusFilter').selectOption('missed');
    assert.equal(await page.locator('#rows tr').count(), 2);
    await page.locator('#statusFilter').selectOption('all');
    await page.locator('#rows tr').first().focus();
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.locator('#rows tr').nth(1).evaluate(n => n === document.activeElement), true);
    await page.locator('#reset').click(); await counts(3, 0, 0);

    const review = JSON.parse(new Review(12, [1, 3, 8]).serialize('clip.webm'));
    await setFile('openExpected', 'review.framequarry.json', review);
    await setFile('openPredicted', 'cuts.json', [0.9, 3.15, 11]);
    await counts(2, 1, 1);
    const incoming = page.waitForEvent('download');
    await page.locator('#report').click();
    const downloaded = await incoming;
    assert.equal(downloaded.suggestedFilename(), 'framequarry-comparison.json');
    const report = JSON.parse(await readFile(await downloaded.path(), 'utf8'));
    assert.deepEqual(report, evaluateCuts([1, 3, 8], [0.9, 3.15, 11], { tolerance: 0.2 }));

    const shotDir = process.env.FRAMEQUARRY_SCREENSHOT_DIR;
    if (shotDir) {
      await mkdir(shotDir, { recursive: true });
      await page.screenshot({ path: join(shotDir, 'cut-comparison.png'), fullPage: true });
    }
    await setFile('openExpected', 'invalid.json', { wrong: true });
    await page.waitForFunction(() => document.querySelector('#status').hasAttribute('data-error'));
    assert.equal(await page.locator('#expectedName').textContent(), 'review.framequarry.json');
    await page.locator('#tolerance').fill('-1');
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('允许误差'));
    assert.equal(await page.locator('#report').isDisabled(), true);
    await page.locator('#reset').click(); await counts(3, 0, 0);
    await setFile('openExpected', 'empty.json', []);
    await setFile('openPredicted', 'many.json', Array.from({ length: 33 }, (_, i) => i + 1));
    await counts(0, 33, 0);
    assert.equal(await page.locator('#rows tr').count(), 30);
    await page.locator('#next').click();
    assert.equal(await page.locator('#rows tr').count(), 3);
    await page.setViewportSize({ width: 320, height: 650 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 321));
    assert.deepEqual(errors, []); assert.deepEqual(uploads, []);
  } finally { await browser.close(); }
});
