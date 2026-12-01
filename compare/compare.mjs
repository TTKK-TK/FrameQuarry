import { evaluateCuts } from '../lib/benchmark.mjs';
import { Review } from '../lib/review.mjs';

const eventLimit = 50_000;
const fileLimit = 8 * 1024 * 1024;
const perPage = 30;
const statusLabels = { match: '匹配', extra: '多检', missed: '漏检' };
const formatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6, useGrouping: false });
const displayNumber = n => formatter.format(n);

/** Read a seconds array, CLI/dataset result, or a versioned FrameQuarry review. */
export function readCutList(data) {
  let cuts, duration = null;
  if (Array.isArray(data)) {
    cuts = data;
  } else if (data?.format === 'framequarry-review') {
    duration = data.source?.duration;
    const review = Review.restore(JSON.stringify(data), { sourceName: data.source?.name, duration });
    // A review includes one shot starting at 0; that opening is not an edit.
    cuts = review.shots.slice(1).map(shot => shot.start);
  } else if (Array.isArray(data?.cuts)) {
    cuts = data.cuts;
    duration = data.duration ?? null;
  } else {
    throw new TypeError('请使用秒数数组、含 cuts 数组的 JSON，或 FrameQuarry 审片记录。');
  }
  if (cuts.length > eventLimit) throw new RangeError('单份切点表最多支持 50,000 个切点。');
  if (duration !== null && (!Number.isFinite(duration) || duration < 0)) throw new RangeError('片长必须是非负秒数。');
  for (const n of cuts) {
    if (!Number.isFinite(n) || n < 0 || n * 1e6 > Number.MAX_SAFE_INTEGER || (duration !== null && n > duration)) {
      throw new RangeError('切点必须是片长范围内的非负秒数。');
    }
  }
  return { cuts: cuts.slice(), duration };
}

/** Accept the BOMs commonly produced by Unix, editors and PowerShell. */
export function decodeCutFile(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > fileLimit) throw new RangeError('请选择不超过 8 MiB 的 JSON。');
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' :
    bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  let values;
  try { values = JSON.parse(new TextDecoder(encoding, { fatal: true }).decode(bytes)); }
  catch { throw new Error('文件不是可读取的 JSON。'); }
  return readCutList(values);
}

export function reportRows(report) {
  const rows = report.matches.map(({ expected, predicted }) => ({
    kind: 'match', expected, predicted, deltaMs: Math.round((predicted - expected) * 1e6) / 1000,
  }));
  for (const predicted of report.extra) rows.push({ kind: 'extra', expected: null, predicted, deltaMs: null });
  for (const expected of report.missed) rows.push({ kind: 'missed', expected, predicted: null, deltaMs: null });
  return rows.sort((a, b) => (a.expected ?? a.predicted) - (b.expected ?? b.predicted));
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = ({ data }) => {
    try { self.postMessage({ report: evaluateCuts(data.expected, data.predicted, { tolerance: data.tolerance }) }); }
    catch (error) { self.postMessage({ error: error.message }); }
  };
} else if (typeof document !== 'undefined') {
  mount();
}

function mount() {
  const get = id => document.getElementById(id);
  const samples = () => ({
    expected: { name: 'Four Horizons · 原始剪辑表', cuts: [3, 6.5, 9.5], duration: 13 },
    predicted: { name: 'Four Horizons · 采样检测', cuts: [3, 6.6, 9.6], duration: 13 },
  });
  let sources = samples();
  let worker, report, active, drawFrame = 0, debounce;
  let rows = [], shown = [], page = 0;
  const reads = { expected: 0, predicted: 0 };
  const canvas = get('chart');

  function status(message, error = false) {
    get('status').textContent = message;
    get('status').toggleAttribute('data-error', error);
  }

  function redraw() {
    if (drawFrame) return;
    drawFrame = requestAnimationFrame(() => {
      drawFrame = 0;
      const width = canvas.clientWidth, height = canvas.clientHeight;
      const scale = Math.min(3, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx || !width) return;
      ctx.scale(scale, scale);
      const extent = Math.max(1, sources.expected.duration || 0, sources.predicted.duration || 0,
        rows.reduce((max, row) => Math.max(max, row.expected ?? 0, row.predicted ?? 0), 0));
      const x = time => 4 + (width - 8) * time / extent;
      const y1 = height * 0.28, y2 = height * 0.72;
      function line(x1, y1, x2, y2, color, weight = 1) {
        ctx.strokeStyle = color; ctx.lineWidth = weight; ctx.beginPath();
        ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
      }
      const ticks = [0, 0.25, 0.5, 0.75, 1];
      const labels = get('ruler');
      labels.replaceChildren(...ticks.map(fraction => {
        const at = extent * fraction;
        line(x(at), 0, x(at), height, '#d9dbcf');
        const span = document.createElement('span'); span.textContent = displayNumber(Number(at.toPrecision(4))) + 's';
        return span;
      }));
      line(0, y1, width, y1, '#a7b7aa'); line(0, y2, width, y2, '#c6afa2');
      function paint(row, highlight) {
        const weight = highlight ? 4 : 2;
        if (row.kind === 'match') line(x(row.expected), y1, x(row.predicted), y2, highlight ? '#313931' : '#9daba0', highlight ? 2 : 1);
        if (row.expected !== null) line(x(row.expected), y1 - 9, x(row.expected), y1 + 9, '#227b70', weight);
        if (row.predicted !== null) line(x(row.predicted), y2 - 9, x(row.predicted), y2 + 9, '#bb4925', weight);
      }
      for (const row of shown) paint(row, false);
      if (active) paint(active, true);
    });
  }

  function renderTable() {
    const filter = get('statusFilter').value;
    shown = rows.filter(row => filter === 'all' || row.kind === filter);
    const pages = Math.max(1, Math.ceil(shown.length / perPage));
    page = Math.max(0, Math.min(page, pages - 1));
    const body = get('rows');
    const fragment = document.createDocumentFragment();
    const setActive = row => { active = row; redraw(); };
    for (const row of shown.slice(page * perPage, (page + 1) * perPage)) {
      const tr = document.createElement('tr');
      tr.tabIndex = 0;
      const badge = document.createElement('span'); badge.className = 'badge ' + row.kind; badge.textContent = statusLabels[row.kind];
      tr.insertCell().append(badge);
      tr.insertCell().textContent = row.expected === null ? '—' : displayNumber(row.expected);
      tr.insertCell().textContent = row.predicted === null ? '—' : displayNumber(row.predicted);
      tr.insertCell().textContent = row.deltaMs === null ? '—' : (row.deltaMs > 0 ? '+' : '') + displayNumber(row.deltaMs);
      tr.onfocus = () => setActive(row); tr.onblur = () => setActive(null);
      tr.onmouseenter = () => setActive(row); tr.onmouseleave = () => setActive(null);
      tr.onkeydown = event => {
        const target = { ArrowDown: tr.nextElementSibling, ArrowUp: tr.previousElementSibling,
          Home: body.firstElementChild, End: body.lastElementChild }[event.key];
        if (target) { event.preventDefault(); target.focus(); }
      };
      fragment.append(tr);
    }
    if (!shown.length) {
      const tr = document.createElement('tr'); const td = tr.insertCell(); td.colSpan = 4;
      td.textContent = '当前没有符合条件的切点。'; fragment.append(tr);
    }
    body.replaceChildren(fragment);
    get('prev').disabled = page === 0;
    get('next').disabled = page + 1 >= pages;
    get('pageInfo').textContent = shown.length ? `${page * perPage + 1}–${Math.min((page + 1) * perPage, shown.length)} / ${shown.length} 条` : '0 条';
    setActive(null);
  }

  function showReport(value) {
    report = value; rows = reportRows(value); page = 0;
    get('matchedCount').textContent = value.truePositives;
    get('extraCount').textContent = value.falsePositives;
    get('missedCount').textContent = value.falseNegatives;
    for (const [id, number] of [['medianError', value.medianAbsoluteErrorSeconds], ['maxError', value.maxAbsoluteErrorSeconds]]) {
      get(id).textContent = number === null ? '—' : displayNumber(number * 1000) + ' ms';
    }
    get('report').disabled = false;
    status(`参考 ${value.expectedCount} 个 · 检测 ${value.predictedCount} 个`);
    renderTable();
  }

  function compare() {
    clearTimeout(debounce);
    worker?.terminate(); worker = null;
    get('report').disabled = true;
    const input = get('tolerance');
    const milliseconds = input.valueAsNumber;
    if (!input.validity.valid || !Number.isFinite(milliseconds) || milliseconds < 0) {
      status('请输入非负的允许误差。当前显示上次完成的结果。', true); return;
    }
    status('正在匹配切点…');
    const data = { expected: sources.expected.cuts, predicted: sources.predicted.cuts, tolerance: milliseconds / 1000 };
    try {
      const job = new Worker(new URL('./compare.mjs', import.meta.url), { type: 'module' });
      worker = job;
      job.onmessage = ({ data: result }) => {
        if (worker !== job) return;
        job.terminate(); worker = null;
        if (result.error) status('比较未完成：' + result.error, true);
        else showReport(result.report);
      };
      job.onerror = () => {
        if (worker !== job) return;
        job.terminate(); worker = null; status('无法启动后台计算，请通过本地服务器或 HTTPS 打开此页。', true);
      };
      job.postMessage(data);
    } catch (error) { status('无法启动后台计算：' + error.message, true); }
  }

  for (const [key, button] of [['expected', 'openExpected'], ['predicted', 'openPredicted']]) {
    const fileInput = get(key + 'File');
    get(button).onclick = () => fileInput.click();
    fileInput.onchange = async () => {
      const file = fileInput.files[0]; fileInput.value = '';
      if (!file) return;
      const id = ++reads[key];
      try {
        if (file.size > fileLimit) throw new RangeError('文件超过 8 MiB。');
        const parsed = decodeCutFile(new Uint8Array(await file.arrayBuffer()));
        if (reads[key] !== id) return;
        sources[key] = { ...parsed, name: file.name };
        get(key + 'Name').textContent = file.name; compare();
      } catch (error) {
        if (reads[key] === id) status('读取失败，保留原切点表。' + error.message, true);
      }
    };
  }
  get('tolerance').oninput = () => {
    get('report').disabled = true;
    worker?.terminate(); worker = null;
    clearTimeout(debounce); debounce = setTimeout(compare, 120);
  };
  get('reset').onclick = () => {
    reads.expected++; reads.predicted++; sources = samples();
    for (const key of ['expected', 'predicted']) get(key + 'Name').textContent = sources[key].name;
    get('tolerance').value = '200'; get('statusFilter').value = 'all'; compare();
  };
  get('statusFilter').onchange = () => { page = 0; renderTable(); };
  get('prev').onclick = () => { page--; renderTable(); };
  get('next').onclick = () => { page++; renderTable(); };
  get('report').onclick = () => {
    if (!report) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2) + '\n'], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = 'framequarry-comparison.json';
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  new ResizeObserver(redraw).observe(canvas);
  compare();
}
