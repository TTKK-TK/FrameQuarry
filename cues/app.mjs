import { parseCutReport, labeledShots } from './alignment.mjs';
import { toCSV, toEDL, toOTIO } from '../lib/exports.mjs';
import { Review } from '../lib/review.mjs';
import { enableOffline } from '../lib/offline.mjs';

const el = (id) => document.getElementById(id),
  player = el('audio'),
  film = el('film');
const reasons = {
  'no-onset': '范围内没有起音',
  'boundary-or-grid': '边界或帧取整超限',
  claimed: '起音已分配给别的剪点',
  'minimum-spacing': '保留相邻镜头长度',
  matched: '已匹配',
};
let audio = null,
  report = null,
  proposal = null,
  applied = null,
  bridge = null,
  candidate = null,
  audioVersion = 0,
  reportVersion = 0,
  planVersion = 0,
  pending = false,
  clock = 0,
  outside = false,
  filmDemo = false;
const left = 13,
  right = 12;
function status(text, error = false) {
  el('status').textContent = text;
  el('status').classList.toggle('error', error);
}
function span() {
  return Math.max(report?.duration || 0, audio?.duration || 0, 0.001);
}
function node(tag, text) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  return e;
}
function channel() {
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' }),
    calls = new Map();
  let id = 0,
    closed = '';
  const stop = (why) => {
    closed = why;
    worker.terminate();
    for (const p of calls.values()) p.reject(Error(why));
    calls.clear();
  };
  worker.onerror = (e) => stop(e.message);
  worker.onmessage = ({ data }) => {
    const c = calls.get(data.id);
    if (!c) return;
    calls.delete(data.id);
    if (data.ok) c.resolve(data.result);
    else c.reject(Error(data.error));
  };
  return {
    close: () => stop('音轨已更换。'),
    call: (type, args) =>
      new Promise((resolve, reject) => {
        if (closed) {
          reject(Error(closed));
          return;
        }
        const key = ++id;
        calls.set(key, { resolve, reject });
        worker.postMessage({ id: key, type, ...args });
      }),
  };
}
function invalidate(clearApplied = false) {
  planVersion++;
  pending = false;
  proposal = null;
  if (clearApplied) applied = null;
  refresh();
}
function updateButtons() {
  el('preview').disabled = !audio || !report || pending;
  el('apply').disabled = !proposal?.feasible || applied === proposal;
  el('reset').disabled = !applied && !proposal;
  el('save').disabled = !applied;
}
function refresh() {
  updateButtons();
  const displayed = proposal ?? applied,
    m = el('matchCount'),
    table = el('rows');
  table.replaceChildren();
  m.textContent = displayed?.feasible
    ? (applied === displayed ? '已应用 ' : '预览 ') + displayed.matched + ' / ' + report.cuts.length
    : report
      ? report.cuts.length + ' 个原剪点'
      : '';
  if (report)
    for (const [i, original] of report.cuts.entries()) {
      const r = displayed?.rows[i],
        tr = node('tr');
      for (const t of [String(i + 1), original.toFixed(3), r?.onset == null ? '—' : r.onset.toFixed(3)])
        tr.append(node('td', t));
      const td = node('td'),
        go = node('button', (r?.revised ?? original).toFixed(3));
      go.onclick = () => seek(r?.revised ?? original);
      go.setAttribute('aria-label', '定位剪点 ' + (i + 1));
      td.append(go);
      tr.append(
        td,
        node('td', r ? (r.shift > 0 ? '+' : '') + (r.shift * 1000).toFixed(1) : '—'),
        node('td', r ? reasons[r.reason] : displayed && !displayed.feasible ? '无安全组合' : '等待预览'),
      );
      table.append(tr);
    }
  el('scrub').max = String(span());
  draw();
}
function setReport(value, name, isDemo) {
  report = value;
  filmDemo = isDemo;
  el('screen').hidden = !isDemo;
  if (isDemo) {
    if (!film.getAttribute('src')) film.src = '../assets/demo.webm';
  } else {
    film.pause();
    film.removeAttribute('src');
    film.load();
  }
  el('reportName').textContent = name;
  el('reportMeta').textContent =
    report.cuts.length +
    ' 个剪点 · ' +
    report.duration.toFixed(3) +
    ' 秒' +
    (report.inferredDuration ? '（时长沿用当前音轨）' : '');
  el('fps').value = report.fps === null ? '' : String(report.fps);
  el('snap').checked = report.fps !== null;
  invalidate(true);
}
async function loadAudio(getFile, name) {
  const token = ++audioVersion;
  candidate?.close();
  candidate = null;
  let next = null;
  try {
    const file = await getFile();
    if (token !== audioVersion) return;
    next = channel();
    candidate = next;
    const result = await next.call('load', { file });
    if (token !== audioVersion) return;
    candidate = null;
    bridge?.close();
    bridge = next;
    next = null;
    const old = audio?.url,
      url = URL.createObjectURL(new Blob([result.bytes], { type: 'audio/wav' }));
    delete result.bytes;
    audio = { ...result, url };
    player.pause();
    player.src = url;
    player.load();
    if (old) URL.revokeObjectURL(old);
    el('audioName').textContent = name;
    el('audioMeta').textContent =
      audio.duration.toFixed(3) +
      ' 秒 · ' +
      audio.sampleRate +
      ' Hz · ' +
      audio.onsets.length +
      ' 个检测起音';
    clock = 0;
    outside = false;
    invalidate(true);
    syncFilm(true);
    status('音轨已分析。点“预览配对”查看剪点会动多少。');
  } catch (e) {
    if (token === audioVersion) status('音轨读取失败：' + e.message, true);
  } finally {
    if (next) {
      if (candidate === next) candidate = null;
      next.close();
    }
  }
}
async function loadReport(getData, name, isDemo = false) {
  const token = ++reportVersion;
  try {
    const data = await getData();
    if (token !== reportVersion) return;
    const parsed = parseCutReport(data, audio?.duration);
    if (isDemo) parsed.source = 'demo.webm';
    setReport(parsed, name, isDemo);
    status('剪点清单已载入。两条轨道均从 0 秒开始。');
  } catch (e) {
    if (token === reportVersion) status('剪点读取失败：' + e.message, true);
  }
}
async function asset(url, type) {
  const r = await fetch(url);
  if (!r.ok) throw Error('示例文件读取失败');
  return r[type]();
}
function demo() {
  loadReport(() => asset('../assets/demo.json', 'json'), 'Four Horizons', true);
  loadAudio(() => asset('../assets/horizon-guide.wav', 'blob'), 'Slate Steps · 原创打击乐');
}
function options() {
  const tolerance = el('tolerance').valueAsNumber / 1000,
    minShot = el('minimum').valueAsNumber / 1000,
    rate = el('fps').value === '' ? null : el('fps').valueAsNumber;
  if (!Number.isFinite(tolerance) || !Number.isFinite(minShot) || (el('snap').checked && rate === null))
    throw Error('请填有效的容差、最短镜头和所需帧率。');
  return { tolerance, minShot, snapFps: el('snap').checked ? rate : null };
}
async function preview(e) {
  e.preventDefault();
  if (!bridge || !report) return;
  const token = ++planVersion;
  try {
    const rule = options();
    pending = true;
    updateButtons();
    const result = await bridge.call('align', {
      cuts: report.cuts,
      duration: report.duration,
      options: rule,
    });
    if (token !== planVersion) return;
    pending = false;
    proposal = {
      ...result,
      options: rule,
      fps: el('fps').value === '' ? null : el('fps').valueAsNumber,
    };
    refresh();
    if (!result.feasible) {
      status(
        '没有可保留全部剪点的安全组合。原表过短的镜头：' +
          result.shortShots
            .map((s) => '第 ' + s.shot + ' 镜')
            .slice(0, 12)
            .join('、') +
          '。可缩短最短镜头或调整容差。',
        true,
      );
      return;
    }
    status(
      '预览匹配 ' +
        result.matched +
        ' 个，保留原位 ' +
        (result.rows.length - result.matched) +
        ' 个。确认后可导出。',
    );
  } catch (err) {
    if (token === planVersion) {
      pending = false;
      updateButtons();
      status('无法配对：' + err.message, true);
    }
  }
}
function seek(t) {
  clock = Math.min(span(), Math.max(0, t));
  outside = !!audio && clock > audio.duration;
  if (audio) {
    if (outside) player.pause();
    player.currentTime = Math.min(clock, audio.duration);
  }
  syncFilm(true);
  drawCursor();
}
function syncFilm(force = false) {
  if (!filmDemo || !Number.isFinite(film.duration)) return;
  const t = Math.min(clock, film.duration);
  if (force || Math.abs(film.currentTime - t) > 0.12) film.currentTime = t;
  if (!player.paused && clock < film.duration) {
    if (film.paused) film.play().catch(() => {});
  } else if (!film.paused) film.pause();
}
function drawCursor() {
  const w = el('ruler').getBoundingClientRect().width;
  el('playhead').style.left = left + (Math.max(0, w - left - right) * clock) / span() + 'px';
  el('clock').textContent = clock.toFixed(3) + ' s';
  el('scrub').value = clock;
  el('scrub').setAttribute('aria-valuetext', clock.toFixed(3) + ' 秒');
}
function draw() {
  const canvas = el('ruler'),
    box = canvas.getBoundingClientRect(),
    w = box.width,
    h = box.height;
  if (!w || !h) return;
  const pixel = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.round(w * pixel);
  canvas.height = Math.round(h * pixel);
  const c = canvas.getContext('2d');
  c.setTransform(pixel, 0, 0, pixel, 0, 0);
  c.fillStyle = '#1c2423';
  c.fillRect(0, 0, w, h);
  const x = (t) => left + ((w - left - right) * t) / span();
  c.font = '10px Consolas,monospace';
  for (let k = 0; k <= 4; k++) {
    const t = (k * span()) / 4,
      px = x(t);
    c.strokeStyle = '#41504a';
    c.beginPath();
    c.moveTo(px, 4);
    c.lineTo(px, h - 23);
    c.stroke();
    c.fillStyle = '#dde2d6';
    c.textAlign = k === 4 ? 'right' : k === 0 ? 'left' : 'center';
    c.fillText(Number(t.toFixed(2)) + 's', px, h - 6);
  }
  const mid = h * 0.34,
    amplitude = h * 0.25;
  if (audio) {
    const data = audio.wave;
    c.fillStyle = '#759b8e';
    let peak = 0;
    for (const v of data) peak = Math.max(peak, v);
    const width = Math.max(1, (x(audio.duration) - x(0)) / data.length);
    for (let i = 0; i < data.length; i++) {
      const y = (data[i] / (peak || 1)) * amplitude;
      c.fillRect(x((i * audio.duration) / data.length), mid - y, width, Math.max(1, 2 * y));
    }
    c.fillStyle = '#84c9c0';
    for (const beat of audio.onsets) {
      const px = x(beat.time);
      c.fillRect(px, h * 0.61, 1, h * 0.1);
    }
  }
  if (report) {
    c.fillStyle = '#f1cc9d';
    for (const t of report.cuts) c.fillRect(x(t) - 1, h * 0.74, 2, 10);
  }
  const plan = proposal ?? applied;
  if (plan?.feasible) {
    c.fillStyle = '#ff875e';
    for (const r of plan.rows) {
      if (r.onset !== null) {
        c.fillRect(x(r.revised) - 1, h * 0.82, 2, 9);
        c.fillRect(
          Math.min(x(r.original), x(r.revised)),
          h * 0.82,
          Math.max(1, Math.abs(x(r.revised) - x(r.original))),
          1,
        );
      }
    }
  }
  drawCursor();
}
function save() {
  if (!applied) return;
  try {
    const type = el('format').value,
      shots = labeledShots(report, applied.cuts),
      fps = applied.fps,
      source = report.source;
    if ((type === 'edl' || type === 'otio') && fps === null)
      throw Error('该格式需要帧率。请填帧率并重新预览、应用。');
    const config = { fps, title: report.title, source };
    let text;
    if (type === 'review') {
      if (!source) throw Error('工作台复核文件需要原影片文件名，请打开带有 source 名称的报告。');
      const data = JSON.stringify({
        format: 'framequarry-review',
        version: 1,
        source: { name: source, duration: report.duration },
        shots: shots.map(({ start, label }) => ({ start, label })),
      });
      text = Review.restore(data, { sourceName: source, duration: report.duration }).serialize(source);
    } else if (type === 'json')
      text =
        JSON.stringify(
          {
            format: 'framequarry-cues',
            version: 1,
            source,
            title: report.title,
            fps,
            duration: report.duration,
            cuts: applied.cuts,
            shots,
            alignment: applied.rows,
          },
          null,
          2,
        ) + '\n';
    else if (type === 'csv') text = toCSV(shots);
    else if (type === 'edl') text = toEDL(shots, config);
    else text = toOTIO(shots, { ...config, source: source ? encodeURIComponent(source) : '' });
    const url = URL.createObjectURL(
        new Blob([text], {
          type: type === 'csv' ? 'text/csv' : type === 'edl' ? 'text/plain' : 'application/json',
        }),
      ),
      a = node('a');
    a.href = url;
    a.download = 'framequarry-cues.' + (type === 'review' ? 'framequarry.json' : type);
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) {
    status('无法导出：' + e.message, true);
  }
}
el('loadWav').onclick = () => el('wavFile').click();
el('loadCuts').onclick = () => el('cutFile').click();
el('wavFile').onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) loadAudio(async () => file, file.name);
};
el('cutFile').onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file)
    loadReport(async () => {
      if (file.size > 8 * 1024 * 1024) throw Error('剪点 JSON 最大 8 MiB');
      return JSON.parse(await file.text());
    }, file.name);
};
el('settings').onsubmit = preview;
el('settings').oninput = () => {
  invalidate(true);
  status('设置已修改，请重新预览。');
};
el('apply').onclick = () => {
  if (!proposal?.feasible) return;
  applied = proposal;
  refresh();
  status('已应用 ' + applied.matched + ' 个匹配，清单可以下载。');
};
el('reset').onclick = () => {
  invalidate(true);
  status('已恢复原剪点。');
};
el('save').onclick = save;
el('ruler').onpointerdown = (e) => {
  const box = el('ruler').getBoundingClientRect();
  seek(((e.clientX - box.left - left) / Math.max(1, box.width - left - right)) * span());
};
el('scrub').oninput = (e) => seek(Number(e.target.value));
el('demo').onclick = demo;
player.ontimeupdate = () => {
  if (!outside) {
    clock = player.currentTime;
    drawCursor();
    syncFilm();
  }
};
player.onplay = () => {
  outside = false;
  clock = player.currentTime;
  syncFilm(true);
};
player.onpause = () => {
  if (filmDemo) film.pause();
};
player.onseeking = () => {
  if (!outside) {
    clock = player.currentTime;
    syncFilm(true);
    drawCursor();
  }
};
film.onloadedmetadata = () => syncFilm(true);
new ResizeObserver(draw).observe(el('ruler'));
enableOffline(el('offline')).catch(() => {});
demo();
