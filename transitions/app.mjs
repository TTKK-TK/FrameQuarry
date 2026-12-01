import { detectCuts, signatureDistance } from '../lib/analysis.mjs';
import { evaluateCuts } from '../lib/benchmark.mjs';
import { gradualCandidates } from '../lib/gradual.mjs';
import { decodeSamples } from '../lib/signature-file.mjs';
import { openFrameReader } from '../lib/video.mjs';

const el = (id) => document.getElementById(id),
  video = el('video'),
  cv = el('timeline');
const state = {
  data: null,
  truth: null,
  reference: null,
  cuts: [],
  soft: [],
  scores: null,
  signals: [],
  selected: 0,
  controller: null,
  objectURL: null,
  name: '',
  id: 0,
  report: null,
};
const round = (n, d = 3) => Number(n.toFixed(d));
function message(text, error = false) {
  el('status').textContent = text;
  el('status').classList.toggle('error', error);
}
function seek(t) {
  if (!state.data) return;
  state.selected = Math.max(0, Math.min(state.data.duration - 0.001, t));
  video.currentTime = state.selected;
  draw();
}
function button(t, label) {
  const b = document.createElement('button');
  b.textContent = label;
  b.onclick = () => seek(t);
  return b;
}
function draw() {
  const r = cv.getBoundingClientRect(),
    w = r.width,
    h = r.height,
    dpr = Math.min(2, devicePixelRatio || 1);
  if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  }
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.fillStyle = '#f2f1e8';
  c.fillRect(0, 0, w, h);
  if (!state.data) return;
  const left = 13,
    right = w - 13,
    base = h - 19,
    x = (t) => left + (t / state.data.duration) * (right - left);
  for (const s of state.soft) {
    c.fillStyle = '#e1a77a77';
    c.fillRect(x(s.start), 5, x(s.end) - x(s.start), base - 5);
  }
  c.strokeStyle = '#8e9c93';
  c.lineWidth = 1.5;
  c.beginPath();
  for (const [i, q] of state.signals.entries()) {
    const y = base - Math.min(1, q.change / 0.45) * (base - 8);
    if (!i) c.moveTo(x(q.time), y);
    else c.lineTo(x(q.time), y);
  }
  c.stroke();
  c.strokeStyle = '#244f61';
  c.lineWidth = 2;
  for (const t of state.cuts) {
    c.beginPath();
    c.moveTo(x(t), 7);
    c.lineTo(x(t), base);
    c.stroke();
  }
  c.fillStyle = '#40555e';
  c.font = '10px Consolas,monospace';
  c.fillText('0 s', left, h - 3);
  const end = round(state.data.duration) + ' s';
  c.fillText(end, right - c.measureText(end).width, h - 3);
  c.strokeStyle = '#a14123';
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(x(state.selected), 2);
  c.lineTo(x(state.selected), base + 3);
  c.stroke();
}
function compute() {
  if (!state.data) return;
  const threshold = Number(el('sensitivity').value),
    minShot = Number(el('minimum').value);
  if (!el('minimum').checkValidity() || el('minimum').value === '') return;
  el('sValue').value = threshold.toFixed(2);
  const target = Number(el('rate').value),
    source = state.data;
  // Sample by integer stride so a user never sees invented or interpolated frames.
  const stride = Math.max(1, Math.round(source.sampleRate / target)),
    rate = source.sampleRate / stride;
  const samples = source.samples.filter((_, i) => i % stride === 0);
  state.cuts = detectCuts(samples, { duration: source.duration, minShot, threshold });
  state.soft = gradualCandidates(samples);
  state.signals = samples.map((s, i) => ({
    time: s.time,
    change: i ? signatureDistance(s.signature, samples[i - 1].signature) : 0,
  }));
  state.scores = state.truth ? evaluateCuts(state.truth.cuts, state.cuts, { tolerance: 0.1 }) : null;
  const q = state.scores;
  for (const [id, key] of [
    ['hit', 'truePositives'],
    ['extra', 'falsePositives'],
    ['miss', 'falseNegatives'],
  ])
    el(id).textContent = q ? q[key] : '—';
  el('scoreNote').textContent = q
    ? '与独立的 6 个硬切标注逐一匹配，允许误差 0.10 秒。'
    : '本地文件没有作者标注，请点候选项观看原画面。';
  el('cuts').replaceChildren(...state.cuts.map((t) => button(t, round(t) + ' s')));
  if (!state.cuts.length) el('cuts').textContent = '当前设置没有检出硬切。';
  el('soft').replaceChildren(
    ...state.soft.map((s) =>
      button(
        s.start,
        (s.kind === 'dip' ? '经黑场渐变' : '叠化候选') +
          ' · ' +
          round(s.start) +
          '–' +
          round(s.end) +
          ' s'
      )
    )
  );
  if (!state.soft.length) el('soft').textContent = '未发现符合条件的持续渐变。';
  el('annotations').textContent = state.truth
    ? '硬切位于 ' +
      state.truth.cuts.join('、') +
      ' 秒。9–10.5 秒叠化，18–20 秒经黑场过渡。5.25 秒闪白一帧，15.5–17.5 秒镜头横移。'
    : '下方可下载 Signal Platform 的独立标注，用于复现实验。';
  el('duration').textContent = round(source.duration) + ' s · ' + round(rate, 2) + ' Hz';
  state.report = {
    source: state.name,
    duration: source.duration,
    sampleRate: rate,
    sampleCount: samples.length,
    threshold,
    minShot,
    cuts: state.cuts,
    gradual: state.soft,
    evaluation: q,
  };
  el('save').disabled = false;
  draw();
  message(state.name + ' · 已分析 ' + samples.length + ' 个真实采样画面。');
}
function show(data, { title, url, truth = null, objectURL = null }) {
  if (state.objectURL) URL.revokeObjectURL(state.objectURL);
  state.data = data;
  state.truth = truth;
  state.name = title;
  state.objectURL = objectURL;
  state.selected = 0;
  el('title').textContent = title;
  video.poster = truth ? '../assets/signal-platform.jpg' : '';
  video.src = url;
  video.load();
  compute();
}
async function demo() {
  state.controller?.abort();
  const id = ++state.id;
  message('正在载入原始采样…');
  try {
    const [features, annotation] = await Promise.all([
      fetch('../assets/signal-platform.fqs'),
      fetch('../assets/signal-platform.json'),
    ]);
    if (!features.ok || !annotation.ok) throw Error('样例资源未能载入。');
    const data = decodeSamples(await features.arrayBuffer()),
      truth = await annotation.json();
    if (id !== state.id) return;
    show(data, { title: '信号月台 · Signal Platform', url: '../assets/signal-platform.webm', truth });
  } catch (e) {
    if (id === state.id) message(e.message, true);
  }
}
async function openFile(file) {
  state.controller?.abort();
  const controller = new AbortController(),
    id = ++state.id;
  state.controller = controller;
  const url = URL.createObjectURL(file);
  let reader,
    kept = false;
  try {
    message('正在读取视频采样…');
    reader = await openFrameReader(url, { signal: controller.signal });
    const sampleRate = Math.min(24, 720 / reader.duration),
      count = Math.max(1, Math.ceil(reader.duration * sampleRate - 1e-9)),
      samples = [];
    for (let i = 0; i < count; i++) {
      const time = i / sampleRate;
      const { signature } = await reader.readAt(time);
      samples.push({ time, signature });
      if (i % 24 === 0 && id === state.id) message('正在读取 ' + i + ' / ' + count + ' 帧…');
    }
    if (id !== state.id) return;
    show({ sampleRate, duration: reader.duration, samples }, { title: file.name, url, objectURL: url });
    kept = true;
  } catch (e) {
    if (id === state.id) message('视频读取失败：' + e.message, true);
  } finally {
    reader?.close();
    if (!kept) URL.revokeObjectURL(url);
  }
}
for (const id of ['sensitivity', 'rate', 'minimum']) el(id).addEventListener('input', compute);
el('open').onclick = () => el('file').click();
el('file').onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) openFile(f);
};
el('demo').onclick = demo;
el('save').onclick = () => {
  if (!state.report) return;
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(state.report, null, 2) + '\n'], { type: 'application/json' })
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = 'framequarry-transitions.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
};
video.ontimeupdate = () => {
  state.selected = video.currentTime;
  draw();
};
cv.onclick = (e) => {
  if (state.data) {
    const b = cv.getBoundingClientRect();
    seek(((e.clientX - b.left - 13) / (b.width - 26)) * state.data.duration);
  }
};
cv.onkeydown = (e) => {
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && state.data) {
    e.preventDefault();
    seek(state.selected + (e.key === 'ArrowLeft' ? -1 : 1) / state.data.sampleRate);
  }
};
new ResizeObserver(draw).observe(cv);
demo();
