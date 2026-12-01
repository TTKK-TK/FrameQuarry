import { detectCuts } from './lib/analysis.mjs';
import { analyzeVideo } from './lib/video.mjs';
import { Review } from './lib/review.mjs';
import { enableOffline } from './lib/offline.mjs';
import { refineCutTimes } from './lib/refine.mjs';
import { formatTime, toCSV, toSRT, toEDL, toOTIO } from './lib/exports.mjs';
import { countSheetPages, makeContactSheet } from './lib/contact-sheet.mjs';

const el = (id) => document.getElementById(id);
const player = el('player');
const cards = el('cards');
const signal = el('signal');
const scrub = el('scrub');
const model = {
  controller: null,
  source: null,
  analysis: null,
  review: null,
  shots: [],
  selected: -1,
  generation: 0,
  refining: null,
  dragDepth: 0,
  pendingDraw: 0,
};

const notes = {
  csv: '包含镜号、起止秒数、时长和镜头名，可用表格软件打开。',
  png: '带画面、镜头名和起止时间的分镜联系表。每页最多 24 镜。',
  edl: 'CMX 3600 非丢帧时间码。请选择目标剪辑时间线使用的整数帧率。',
  otio: '含源素材名称和片段时间范围。导入剪辑软件后可重新关联本地原片。',
  srt: '用每个镜头的名称生成一段字幕，时间与原片相同。',
  review: '保存手动切点和命名。下次打开同一部影片后，点“恢复审片记录”。',
};

function status(message) {
  el('loadState').textContent = message;
}
function boardStatus(message) {
  el('boardMessage').textContent = message;
}
function shotName(shot, i) {
  return shot.label || '镜头 ' + String(i + 1).padStart(2, '0');
}
function seconds(value) {
  return Number(value.toFixed(2)).toString();
}
function currentTime() {
  return Number.isFinite(player.currentTime) ? player.currentTime : 0;
}
function options() {
  return {
    threshold: 0.46 - Number(el('sensitivity').value) * 0.0042,
    minShot: Number(el('minShot').value),
    duration: model.analysis.duration,
  };
}

function shotAt(time) {
  const shots = model.shots;
  if (!shots.length) return -1;
  let left = 0,
    right = shots.length - 1;
  while (left < right) {
    const middle = Math.ceil((left + right) / 2);
    // Native video seeks round to microseconds (e.g. 6.6000000000000005 -> 6.6).
    if (shots[middle].start <= time + 1e-6) left = middle;
    else right = middle - 1;
  }
  return left;
}

function nearestThumbnail(shot) {
  const { interval, samples } = model.analysis;
  const near = Math.max(
    0,
    Math.min(samples.length - 1, Math.round((shot.start + shot.end) / (2 * interval)))
  );
  return samples[near]?.thumbnail;
}

function setSelected(index) {
  if (index === model.selected) return;
  cards.children[model.selected]?.removeAttribute('aria-current');
  model.selected = index;
  cards.children[index]?.setAttribute('aria-current', 'true');
  el('merge').disabled = index < 1;
}

function scheduleDraw() {
  if (model.pendingDraw) return;
  model.pendingDraw = requestAnimationFrame(() => {
    model.pendingDraw = 0;
    const bounds = signal.getBoundingClientRect();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    signal.width = Math.max(1, Math.round(bounds.width * ratio));
    signal.height = Math.max(1, Math.round(bounds.height * ratio));
    const ctx = signal.getContext('2d');
    ctx.scale(ratio, ratio);
    const { width, height } = bounds;
    const { analysis, shots } = model;
    if (!analysis || !width) return;
    const x = (t) => (t / analysis.duration) * width;
    const step = Math.max(1, width / analysis.samples.length);
    for (const sample of analysis.samples) {
      const amplitude = Math.max(2, Math.sqrt(sample.change || 0) * (height - 7));
      ctx.fillStyle = '#797e70';
      ctx.fillRect(x(sample.time), height - amplitude, Math.max(1, step * 0.75), amplitude);
    }
    ctx.fillStyle = '#c94220';
    for (const shot of shots.slice(1)) ctx.fillRect(x(shot.start), 0, 1.5, height);
    ctx.fillStyle = '#22251d';
    ctx.fillRect(Math.min(width - 2, x(currentTime())), 0, 2, height);
  });
}

function syncPlayer() {
  const time = currentTime();
  el('clock').textContent = formatTime(time);
  scrub.value = String(time);
  scrub.setAttribute('aria-valuetext', formatTime(time));
  setSelected(shotAt(time));
  scheduleDraw();
}

function renderBoard() {
  model.shots = model.review?.shots || [];
  const { shots, review, analysis } = model;
  const fragment = document.createDocumentFragment();
  for (const [index, shot] of shots.entries()) {
    const card = document.createElement('article');
    card.className = 'card';
    const button = document.createElement('button');
    button.className = 'preview';
    button.type = 'button';
    button.setAttribute('aria-label', '跳到' + shotName(shot, index) + '，' + formatTime(shot.start));
    const img = new Image();
    img.alt = '';
    img.loading = index < 4 ? 'eager' : 'lazy';
    const thumbnail = nearestThumbnail(shot);
    if (thumbnail) img.src = thumbnail;
    const n = document.createElement('span');
    n.className = 'seq';
    n.textContent = String(index + 1).padStart(2, '0');
    button.append(img, n);
    button.addEventListener('click', () => {
      player.currentTime = shot.start;
      syncPlayer();
      setSelected(index);
    });
    const body = document.createElement('div');
    body.className = 'card-body';
    const label = document.createElement('input');
    label.type = 'text';
    label.maxLength = 160;
    label.value = shot.label || '';
    label.placeholder = shotName(shot, index);
    label.setAttribute('aria-label', '第 ' + (index + 1) + ' 镜名称');
    label.addEventListener('change', () => {
      if (review.rename(index, label.value)) {
        renderBoard();
        boardStatus('镜头名称已更新。');
      }
    });
    label.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') label.blur();
    });
    const time = document.createElement('div');
    time.className = 'timecode';
    time.textContent = formatTime(shot.start) + ' — ' + formatTime(shot.end);
    body.append(label, time);
    card.append(button, body);
    fragment.append(card);
  }
  cards.replaceChildren(fragment);
  model.selected = -1;
  el('shotCount').textContent = review ? shots.length : '—';
  el('totalTime').textContent = analysis ? seconds(analysis.duration) : '—';
  el('sampleTime').textContent = analysis ? seconds(analysis.interval) : '—';
  for (const id of ['split', 'redetect', 'exportOpen', 'importReview']) el(id).disabled = !review;
  el('merge').disabled = true;
  el('refine').disabled = !review || shots.length < 2 || model.refining === model.generation;
  el('undo').disabled = !review?.canUndo;
  el('redo').disabled = !review?.canRedo;
  scrub.disabled = !analysis;
  scrub.max = analysis?.duration || 1;
  const ruler = el('ruler');
  ruler.replaceChildren(
    ...(analysis ? [0, 0.25, 0.5, 0.75, 1] : [0]).map((fraction) => {
      const tick = document.createElement('span');
      tick.textContent = formatTime(fraction * (analysis?.duration || 0)).split('.')[0];
      return tick;
    })
  );
  syncPlayer();
}

async function openSource(source) {
  const version = ++model.generation;
  model.controller?.abort();
  const previous = model.source;
  model.source = source;
  player.pause();
  player.poster = source.demo ? './assets/poster.jpg' : '';
  player.src = source.url;
  if (previous?.owned) URL.revokeObjectURL(previous.url);
  model.controller = new AbortController();
  model.analysis = null;
  model.review = null;
  renderBoard();
  el('sourceTitle').textContent = source.title;
  el('sourceMeta').textContent = source.demo ? '原创样片' : '本地文件';
  status('读取视频…');
  boardStatus('正在分析影片。');
  try {
    const analysis = await analyzeVideo(source.url, {
      signal: model.controller.signal,
      onProgress: (p) => {
        if (version === model.generation) status('提取画面 ' + Math.round(p * 100) + '%');
      },
    });
    if (version !== model.generation) return;
    model.analysis = analysis;
    model.review = new Review(analysis.duration, detectCuts(analysis.samples, options()));
    status('分析完成 · ' + analysis.samples.length + ' 帧');
    el('sourceMeta').textContent = analysis.width + ' × ' + analysis.height;
    boardStatus('点缩略图回看，点镜头名改名。');
    renderBoard();
  } catch (error) {
    if (version !== model.generation || error.name === 'AbortError') return;
    status('无法分析这段视频');
    boardStatus(error.message || '浏览器可能不支持这个编码，请试用 MP4 或 WebM。');
  }
}

function loadFile(file) {
  if (file)
    openSource({ title: file.name, name: file.name, url: URL.createObjectURL(file), owned: true });
}
function loadDemo() {
  return openSource({
    title: 'Four Horizons',
    name: 'demo.webm',
    url: new URL('./assets/demo.webm', import.meta.url).href,
    demo: true,
  });
}

el('refine').onclick = async () => {
  const { review, analysis, generation, source, controller } = model;
  if (!review || !analysis || model.refining === generation) return;
  const cuts = review.shots.slice(1).map((shot) => shot.start);
  model.refining = generation;
  el('refine').disabled = true;
  try {
    const refined = await refineCutTimes(source.url, {
      samples: analysis.samples,
      duration: analysis.duration,
      cuts,
      signal: controller.signal,
      onProgress: (part) => {
        if (generation === model.generation) boardStatus('精调切点 ' + Math.round(part * 100) + '%');
      },
    });
    if (model.review !== review || generation !== model.generation) return;
    const current = review.shots.slice(1);
    if (current.length !== cuts.length || current.some((shot, i) => shot.start !== cuts[i])) {
      boardStatus('切点已被手动修改。可以重新运行精调。');
      return;
    }
    const changed = refined.filter((time, i) => Math.abs(time - cuts[i]) > 0.000001).length;
    if (changed && review.retime(refined)) {
      renderBoard();
      boardStatus('已细化 ' + changed + ' 个切点，可撤销。');
    } else boardStatus('没有需要移动的切点。');
  } catch (error) {
    if (generation === model.generation && error.name !== 'AbortError')
      boardStatus('精调失败：' + error.message);
  } finally {
    if (model.refining === generation) model.refining = null;
    el('refine').disabled =
      !model.review || model.shots.length < 2 || model.refining === model.generation;
  }
};

function edit(action, success, failure) {
  if (!model.review) return;
  if (action()) {
    renderBoard();
    boardStatus(success);
  } else if (failure) boardStatus(failure);
}
el('openFile').onclick = () => el('fileInput').click();
el('fileInput').onchange = (e) => {
  loadFile(e.target.files[0]);
  e.target.value = '';
};
el('loadDemo').onclick = loadDemo;
el('sensitivity').oninput = () => {
  el('sensitivityValue').value = el('sensitivity').value;
};
el('redetect').onclick = () =>
  edit(
    () => model.review.replaceCuts(detectCuts(model.analysis.samples, options())),
    '已应用新切点，可撤销。',
    '当前设置得到相同的切点。'
  );
el('split').onclick = () =>
  edit(() => model.review.split(currentTime()), '已添加切点。', '播放位置已经是切点或片头片尾。');
el('merge').onclick = () => edit(() => model.review.merge(model.selected), '已与上一镜合并。');
el('undo').onclick = () => edit(() => model.review.undo(), '已撤销上一步。');
el('redo').onclick = () => edit(() => model.review.redo(), '已重做上一步。');
el('helpOpen').onclick = () => el('help').showModal();
el('importReview').onclick = () => el('reviewInput').click();
el('reviewInput').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || !model.review) return;
  const version = model.generation;
  try {
    if (file.size > 8 * 1024 * 1024) throw Error('审片记录超过 8 MiB。');
    const json = await file.text();
    if (version !== model.generation) return;
    const restored = Review.restore(json, {
      sourceName: model.source.name,
      duration: model.analysis.duration,
    });
    model.review = restored;
    renderBoard();
    boardStatus('已恢复审片记录。');
  } catch (error) {
    boardStatus('无法恢复：' + error.message);
  }
};
scrub.oninput = () => {
  player.currentTime = Number(scrub.value);
  syncPlayer();
};
for (const evt of ['timeupdate', 'seeked', 'loadedmetadata']) player.addEventListener(evt, syncPlayer);
new ResizeObserver(scheduleDraw).observe(signal);

const drop = document.querySelector('.drop-layer');
function hasFiles(event) {
  return Array.from(event.dataTransfer?.types || []).includes('Files');
}
window.addEventListener('dragenter', (e) => {
  if (hasFiles(e)) {
    e.preventDefault();
    model.dragDepth++;
    drop.hidden = false;
  }
});
window.addEventListener('dragover', (e) => {
  if (hasFiles(e)) e.preventDefault();
});
window.addEventListener('dragleave', (e) => {
  if (hasFiles(e)) {
    model.dragDepth = Math.max(0, model.dragDepth - 1);
    drop.hidden = !model.dragDepth;
  }
});
window.addEventListener('drop', (e) => {
  if (hasFiles(e)) {
    e.preventDefault();
    model.dragDepth = 0;
    drop.hidden = true;
    loadFile(e.dataTransfer.files[0]);
  }
});
window.addEventListener('dragend', () => {
  model.dragDepth = 0;
  drop.hidden = true;
});

function exportFields() {
  const type = el('exportType').value;
  el('fpsField').hidden = !['edl', 'otio'].includes(type);
  el('pageField').hidden = type !== 'png' || countSheetPages(model.shots.length) < 2;
  el('exportNote').textContent = notes[type];
}
el('exportOpen').onclick = () => {
  const pages = countSheetPages(model.shots.length);
  el('exportPage').replaceChildren(
    ...Array.from({ length: pages }, (_, i) => new Option(String(i + 1), String(i + 1)))
  );
  exportFields();
  el('exportDialog').showModal();
};
el('exportClose').onclick = () => el('exportDialog').close();
el('exportType').onchange = exportFields;
el('exportForm').onsubmit = async (e) => {
  e.preventDefault();
  const type = el('exportType').value;
  const source = model.source;
  const page = Number(el('exportPage').value || 1);
  const shots = model.shots.map((shot, i) => ({ ...shot, label: shotName(shot, i) }));
  const config = { fps: Number(el('exportFps').value), title: source.title, source: source.name };
  const stem =
    source.name.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'framequarry';
  const version = model.generation;
  el('download').disabled = true;
  try {
    let blob;
    if (type === 'png') {
      blob = await makeContactSheet(
        shots.map((shot) => ({ ...shot, thumbnail: nearestThumbnail(shot) })),
        { title: source.title, page }
      );
    } else {
      const writers = {
        csv: () => toCSV(shots),
        srt: () => toSRT(shots),
        edl: () => toEDL(shots, config),
        otio: () => toOTIO(shots, config),
        review: () => model.review.serialize(source.name),
      };
      const mimes = {
        csv: 'text/csv',
        srt: 'application/x-subrip',
        edl: 'text/plain',
        otio: 'application/json',
        review: 'application/json',
      };
      blob = new Blob([writers[type]()], { type: mimes[type] + ';charset=utf-8' });
    }
    if (version !== model.generation) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download =
      stem +
      (type === 'png' && countSheetPages(shots.length) > 1 ? '-p' + page : '') +
      (type === 'review' ? '.framequarry.json' : '.' + type);
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    el('exportDialog').close();
    boardStatus('已生成 ' + a.download + '。');
  } catch (error) {
    el('exportNote').textContent = '导出失败：' + error.message;
  } finally {
    el('download').disabled = false;
  }
};

renderBoard();
loadDemo();
enableOffline(el('offlineSave')).catch(() => {});
