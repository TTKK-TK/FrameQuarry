import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright is an optional developer dependency. The workbench does not need it.
const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const screenshotDir = process.env.FRAMEQUARRY_SCREENSHOT_DIR;
const fixture = await readFile(join(root, 'assets', 'demo.webm'));
const truth = JSON.parse(await readFile(join(root, 'assets', 'demo.json'), 'utf8'));
const label = 'Alpine "ember", 山脊';
let server;
let browser;

async function getBaseURL() {
  if (process.env.FRAMEQUARRY_TEST_URL) return process.env.FRAMEQUARRY_TEST_URL;
  server = spawn(process.execPath, [join(root, 'tools', 'serve.mjs')], {
    cwd: root, env: { ...process.env, PORT: '0' }, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [message] = await once(server.stdout, 'data', { signal: AbortSignal.timeout(10_000) });
  const address = String(message).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(address, 'Local server startup must report its bound address');
  return address;
}

function waitForCount(page, n) {
  return page.waitForFunction(expected => document.querySelectorAll('#cards .card').length === expected, n);
}

async function saveScreenshot(page, filename) {
  if (!screenshotDir) return;
  await mkdir(screenshotDir, { recursive: true });
  await page.screenshot({ path: join(screenshotDir, filename), fullPage: true, animations: 'disabled' });
}

async function exportFile(page, type) {
  await page.locator('#exportOpen').click();
  await page.locator('#exportType').selectOption(type);
  if (type === 'edl' || type === 'otio') await page.locator('#exportFps').selectOption('25');
  const incoming = page.waitForEvent('download');
  await page.locator('#download').click();
  const download = await incoming;
  assert.equal(await download.failure(), null);
  const bytes = await readFile(await download.path());
  const suffix = type === 'review' ? '.framequarry.json' : '.' + type;
  assert.ok(download.suggestedFilename().endsWith(suffix));
  return bytes;
}

async function openFile(page, name, bytes = fixture, mimeType = 'video/webm') {
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#openFile').click();
  await (await chooser).setFiles({ name, mimeType, buffer: bytes });
}

async function importReview(page, bytes) {
  const chooser = page.waitForEvent('filechooser');
  await page.locator('#importReview').click();
  await (await chooser).setFiles({ name: 'review.framequarry.json', mimeType: 'application/json', buffer: bytes });
}

async function checkDemo(page) {
  await waitForCount(page, truth.cuts.length + 1);
  await page.waitForFunction(() => [...document.querySelectorAll('#cards img')].every(image => image.naturalWidth > 0));
  await saveScreenshot(page, 'desktop-demo.png');
  const shots = JSON.parse(await exportFile(page, 'review')).shots;
  const interval = Number(await page.locator('#sampleTime').textContent());
  assert.ok(interval > 0);
  assert.equal(Number(await page.locator('#totalTime').textContent()), truth.duration);
  for (const [i, expected] of truth.cuts.entries()) {
    assert.ok(Math.abs(shots[i + 1].start - expected) <= interval + 1e-7, 'Cut within one sample at ' + expected);
  }
}

async function checkEdits(page) {
  const slider = page.locator('#scrub');
  const box = await slider.boundingBox();
  await slider.click({ position: { x: Math.round(box.width * 0.14), y: Math.round(box.height / 2) } });
  assert.ok(await page.locator('#player').evaluate(video => video.currentTime > 0.1 && video.currentTime < 3));
  await page.locator('#split').click();
  await waitForCount(page, 5);
  await page.locator('#undo').click();
  await waitForCount(page, 4);
  await page.locator('#redo').click();
  await waitForCount(page, 5);
  const first = page.locator('#cards input').first();
  await first.fill(label);
  await first.press('Enter');
  await page.locator('#cards .preview').nth(1).click();
  await page.locator('#merge').click();
  await waitForCount(page, 4);
  await page.locator('#undo').click();
  await waitForCount(page, 5);
  await page.locator('#sensitivity').press('Home');
  await page.locator('#redetect').click();
  await waitForCount(page, 1);
  assert.equal(await first.inputValue(), label);
  await page.locator('#undo').click();
  await waitForCount(page, 5);
  // Detection settings are intentionally carried over when another clip opens.
  const sensitivity = page.locator('#sensitivity');
  for (let i = 0; i < 5; i++) await sensitivity.press('PageUp');
  assert.equal(await sensitivity.inputValue(), '50');
}

async function checkContactSheet(page, bytes) {
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  // Decode the actual downloaded blob and measure colored picture coverage.
  // A valid PNG header, black canvas, or labels on an empty form isn't enough.
  const photo = await page.evaluate(async base64 => {
    const raw = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([raw], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = 96; canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, 96, 64);
    const { data } = ctx.getImageData(0, 0, 96, 64);
    let colorful = 0;
    for (let i = 0; i < data.length; i += 4) {
      const low = Math.min(data[i], data[i + 1], data[i + 2]);
      const high = Math.max(data[i], data[i + 1], data[i + 2]);
      if (high - low > 32) colorful++;
    }
    const info = { width: bitmap.width, height: bitmap.height, fraction: colorful / (96 * 64) };
    bitmap.close();
    return info;
  }, bytes.toString('base64'));
  assert.ok(photo.width > 600 && photo.height > 400 && photo.fraction > 0.1, JSON.stringify(photo));
}

async function checkRefinement(page) {
  const movingLabel = page.locator('#cards input').nth(3);
  await movingLabel.fill('Tidal rise');
  await movingLabel.press('Enter');
  const snapshot = async () => JSON.parse(await exportFile(page, 'review')).shots;
  const coarse = await snapshot();
  await page.locator('#refine').click();
  await page.waitForFunction(() => document.querySelector('#boardMessage').textContent.includes('已细化'));
  const precise = await snapshot();
  assert.equal(precise.length, coarse.length);
  assert.equal(precise[1].start, coarse[1].start, 'Manual split is stable');
  assert.deepEqual(precise.map(s => s.label), coarse.map(s => s.label));
  assert.equal(precise[3].label, 'Tidal rise');
  for (const [i, known] of truth.cuts.entries()) {
    assert.ok(Math.abs(precise[i + 2].start - known) <= 1 / truth.fps, 'Refined fixture cut near ' + known);
  }
  assert.ok(precise[3].start < coarse[3].start);
  await page.locator('#undo').click();
  assert.deepEqual(await snapshot(), coarse);
  await page.locator('#redo').click();
  assert.deepEqual(await snapshot(), precise);
}

async function checkExports(page) {
  const csv = (await exportFile(page, 'csv')).toString('utf8');
  assert.ok(csv.includes('"Alpine ""ember"", 山脊"'));
  assert.equal(csv.trim().split(/\r?\n/).length, 6);
  const srt = (await exportFile(page, 'srt')).toString('utf8');
  assert.ok(srt.includes('00:00:00,000 --> ') && srt.includes(label));
  assert.equal(srt.match(/ --> /g).length, 5);
  const edl = (await exportFile(page, 'edl')).toString('utf8');
  assert.match(edl, /FCM: NON-DROP FRAME/);
  assert.equal(edl.match(/^\d{3}\s+/gm).length, 5);
  const timeline = JSON.parse(await exportFile(page, 'otio'));
  const clips = timeline.tracks.children[0].children;
  assert.equal(clips.length, 5);
  assert.equal(clips[0].name, label);
  assert.equal(clips[0].source_range.duration.rate, 25);
  assert.equal(clips.reduce((frames, c) => frames + c.source_range.duration.value, 0), truth.duration * 25);
  await checkContactSheet(page, await exportFile(page, 'png'));
  const saved = await exportFile(page, 'review');
  assert.equal(JSON.parse(saved).shots[0].label, label);
  assert.equal(JSON.parse(saved).shots.length, 5);
  await page.locator('#cards .preview').nth(1).click();
  await page.locator('#merge').click();
  await waitForCount(page, 4);
  await importReview(page, saved);
  await waitForCount(page, 5);
  assert.equal(await page.locator('#cards input').first().inputValue(), label);
  await importReview(page, Buffer.from('{'));
  await page.waitForFunction(() => document.querySelector('#boardMessage').textContent.includes('无法恢复'));
  assert.deepEqual(JSON.parse(await exportFile(page, 'review')), JSON.parse(saved));
  return saved;
}

async function checkSourceSwitching(page, saved) {
  await openFile(page, 'broken.webm', Buffer.from('broken'));
  await page.waitForFunction(() => document.querySelector('#loadState').textContent.includes('无法分析'));
  assert.equal(await page.locator('#exportOpen').isDisabled(), true);
  // The last upload must have different pixel contents and duration, so a stale
  // result cannot pass simply because the displayed filename was updated.
  const recording = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 96; canvas.height = 64;
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(12);
    try {
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
      const chunks = [];
      const stopped = new Promise((resolve, reject) => {
        recorder.ondataavailable = event => chunks.push(event.data);
        recorder.onstop = resolve;
        recorder.onerror = event => reject(event.error || Error('Could not record test clip.'));
      });
      recorder.start(150);
      for (let i = 0; i < 10; i++) {
        ctx.fillStyle = '#315a66'; ctx.fillRect(0, 0, 96, 64);
        ctx.fillStyle = '#6a886d'; ctx.fillRect(i, 2, 5, 3);
        await new Promise(resolve => setTimeout(resolve, 90));
      }
      recorder.stop();
      await stopped;
      return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
    } finally {
      stream.getTracks().forEach(track => track.stop());
    }
  });
  await openFile(page, 'first.webm');
  await openFile(page, 'second.webm');
  await openFile(page, 'latest.webm', Buffer.from(recording));
  await waitForCount(page, 1);
  assert.equal(await page.locator('#sourceTitle').textContent(), 'latest.webm');
  assert.equal(await page.locator('#sourceMeta').textContent(), '96 × 64');
  const latest = JSON.parse(await exportFile(page, 'review'));
  assert.equal(latest.source.name, 'latest.webm');
  assert.ok(latest.source.duration > 0 && latest.source.duration < truth.duration);
  assert.equal(latest.shots.length, 1);
  assert.equal(latest.shots[0].label, '');
  await importReview(page, saved);
  await page.waitForFunction(() => document.querySelector('#boardMessage').textContent.includes('无法恢复'));
  assert.deepEqual(JSON.parse(await exportFile(page, 'review')), latest);
}

async function checkMobile(browser, url) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    await page.goto(url);
    await waitForCount(page, 4);
    for (const viewport of [{ width: 320, height: 568 }, { width: 740, height: 360 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      const actual = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth,
      }));
      assert.ok(actual.scroll <= actual.viewport + 1, 'Horizontal overflow at ' + JSON.stringify(viewport));
    }
    await page.locator('#helpOpen').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#help').isVisible(), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#help').isVisible(), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'helpOpen');
    const scrub = page.locator('#scrub');
    await scrub.press('Home'); await scrub.press('ArrowRight');
    assert.ok(Number(await scrub.inputValue()) > 0);
    const timecode = await page.locator('#cards .timecode').nth(2).textContent();
    const start = timecode.split(' — ')[0].split(':').reduce((t, part) => t * 60 + Number(part), 0);
    await page.locator('#cards .preview').nth(2).press('Enter');
    // The player rounds floating-point seek positions. After the native seeked
    // event, a timestamp such as 6.6 must still select the shot starting there.
    await page.waitForFunction(expected => {
      const video = document.querySelector('#player');
      return !video.seeking && Math.abs(video.currentTime - expected) < 0.002;
    }, start);
    const selected = await page.locator('#cards .card[aria-current] .seq').allTextContents();
    assert.deepEqual(selected, ['03']);
    await page.evaluate(() => window.scrollTo(0, 0));
    await saveScreenshot(page, 'mobile-demo.png');
  } finally {
    await context.close();
  }
}

async function checkOffline(page) {
  const supported = await page.evaluate(() => window.isSecureContext && 'serviceWorker' in navigator);
  if (!supported) {
    console.log('SKIP offline reload: service workers require localhost or HTTPS');
    return;
  }
  await page.locator('#offlineSave').click();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  const context = page.context();
  await context.setOffline(true);
  try {
    await page.reload();
    await waitForCount(page, 4);
    const range = await page.evaluate(async () => {
      const response = await fetch('./assets/demo.webm', { headers: { Range: 'bytes=0-15' } });
      const data = new Uint8Array(await response.arrayBuffer());
      return { status: response.status, length: data.length, header: Array.from(data.subarray(0, 4)) };
    });
    assert.deepEqual(range, { status: 206, length: 16, header: [0x1a, 0x45, 0xdf, 0xa3] });
    await page.getByRole('link',{name:'转场实验室 ↗'}).click();
    await page.waitForFunction(()=>document.querySelector('#hit')?.textContent==='4');
    const secondRange=await page.evaluate(async()=>{
      const response=await fetch('../assets/signal-platform.webm',{headers:{Range:'bytes=16-31'}});
      return [response.status,(await response.arrayBuffer()).byteLength];
    });
    assert.deepEqual(secondRange,[206,16]);
    console.log('PASS offline reload, four decoded shots and a WebM byte-range response');
  } finally {
    await context.setOffline(false);
  }
}

try {
  let chromium;
  try {
    ({ chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright'));
  } catch (cause) {
    throw new Error('Install playwright first, or set PLAYWRIGHT_MODULE to its installed package path.', { cause });
  }
  const url = await getBaseURL();
  browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_BIN || undefined });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 }, acceptDownloads: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await checkDemo(page); console.log('PASS demo boundaries and rendered thumbnails');
  await checkEdits(page); console.log('PASS split, merge, rename, undo, redo and re-detection');
  await checkRefinement(page); console.log('PASS refined boundaries, manual cut, labels, undo and redo');
  const saved = await checkExports(page); console.log('PASS six downloads and review restoration');
  await checkSourceSwitching(page, saved); console.log('PASS unsupported file, repeated replacement and source validation');
  await checkMobile(browser, url); console.log('PASS phone layouts and keyboard controls');
  const lab=await browser.newPage({viewport:{width:1280,height:860},acceptDownloads:true});
  lab.on('pageerror',error=>errors.push(error.message));
  await lab.goto(new URL('transitions/',url.endsWith('/')?url:url+'/').href);
  await lab.waitForFunction(()=>document.getElementById('hit').textContent==='4');
  assert.equal(await lab.locator('#miss').innerText(),'2');
  assert.equal(await lab.locator('#soft button').count(),2);
  await lab.locator('#sensitivity').fill('0.08');
  assert.equal(await lab.locator('#extra').innerText(),'3');
  await lab.locator('#soft button').last().click();
  await lab.waitForFunction(()=>Math.abs(document.getElementById('video').currentTime-18)<.1);
  const download=lab.waitForEvent('download');await lab.locator('#save').click();
  const report=JSON.parse(await readFile(await (await download).path(),'utf8'));
  assert.equal(report.evaluation.truePositives,6);
  await lab.locator('#file').setInputFiles({name:'four-horizons.webm',mimeType:'video/webm',buffer:fixture});
  await lab.waitForFunction(()=>document.getElementById('status').textContent.includes('four-horizons.webm · 已分析'),null,{timeout:120000});
  assert.equal(await lab.locator('#hit').innerText(),'—');
  await lab.locator('#file').setInputFiles({name:'invalid.webm',mimeType:'video/webm',buffer:Buffer.from('invalid')});
  await lab.waitForFunction(()=>document.getElementById('status').textContent.includes('视频读取失败'));
  assert.equal(await lab.locator('#title').innerText(),'four-horizons.webm');
  await lab.locator('#demo').click();
  await lab.waitForFunction(()=>document.getElementById('hit').textContent==='6');
  await lab.setViewportSize({width:320,height:700});
  assert.ok(await lab.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await lab.close();
  console.log('PASS gradual transitions, parameter sweep, private video import and reference report');
  await checkOffline(page);
  assert.deepEqual(errors, []);
} finally {
  try { await browser?.close(); } finally { server?.kill(); }
}
