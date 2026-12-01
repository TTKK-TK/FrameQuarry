import { buildShots } from '../lib/analysis.mjs';
import { Review } from '../lib/review.mjs';

const scale = 1e6,
  maxSec = 24 * 3600;
function micros(s, field) {
  if (!Number.isFinite(s) || s < 0 || s > maxSec)
    throw RangeError(field + ' must be in seconds, between 0 and 24 hours.');
  return Math.round(s * scale);
}
function ordered(list, field, max) {
  if (!Array.isArray(list) || list.length > max)
    throw RangeError(field + ' exceeds its supported count.');
  let previous = -1;
  return list.map((s) => {
    const t = micros(s, field);
    if (t <= previous)
      throw RangeError(field + ' must be strictly increasing to the nearest microsecond.');
    previous = t;
    return t;
  });
}
function lowerBound(list, v) {
  let l = 0,
    r = list.length;
  while (l < r) {
    const m = (l + r) >>> 1;
    if (list[m] < v) l = m + 1;
    else r = m;
  }
  return l;
}
function better(a, b) {
  return (
    !b ||
    a.matches > b.matches ||
    (a.matches === b.matches && (a.cost < b.cost || (a.cost === b.cost && a.residual < b.residual)))
  );
}

/** Keep every cut, maximizing matches first and minimizing movement second.
 * Each layer is one cut; prefix bests over ordered previous positions enforce
 * minimum spacing without making irreversible nearest-neighbor choices. */
export function alignCuts(
  cuts,
  onsetTimes,
  duration,
  { tolerance = 0.16, minShot = 0.3, snapFps = null } = {},
) {
  const d = micros(duration, 'duration'),
    tol = micros(tolerance, 'tolerance'),
    gap = micros(minShot, 'minShot');
  if (
    d <= 0 ||
    gap < 1000 ||
    tol > 5 * scale ||
    (snapFps !== null && (!Number.isFinite(snapFps) || snapFps < 1 || snapFps > 240))
  )
    throw RangeError('Invalid duration, minimum shot, tolerance or frame rate.');
  const original = ordered(cuts, 'cuts', 2000),
    audio = ordered(onsetTimes, 'onsets', 50000);
  if (original.some((x) => x <= 0 || x >= d))
    throw RangeError('Cuts must be strictly inside the video.');
  let previous = [{ position: 0, matches: 0, cost: 0, residual: 0, parent: null, onset: -1 }],
    pairs = 0;
  const audits = [];
  for (const cut of original) {
    const a = lowerBound(audio, cut - tol),
      b = lowerBound(audio, cut + tol + 1);
    if ((pairs += b - a) > 250000)
      throw RangeError('Too many candidate pairs; shorten tolerance or import fewer cuts.');
    const options = [{ position: cut, onset: -1 }],
      eligible = [];
    for (let j = a; j < b; j++) {
      const position =
        snapFps === null
          ? audio[j]
          : Math.round((Math.round((audio[j] * snapFps) / scale) * scale) / snapFps);
      if (position >= gap && d - position >= gap && Math.abs(position - cut) <= tol) {
        options.push({ position, onset: j });
        eligible.push(j);
      }
    }
    audits.push({ near: b - a, eligible });
    options.sort((x, y) => x.position - y.position || x.onset - y.onset);
    const next = [];
    let p = 0,
      best = null;
    for (const o of options) {
      while (p < previous.length && previous[p].position + gap <= o.position) {
        if (better(previous[p], best)) best = previous[p];
        p++;
      }
      if (!best) continue;
      const n = {
        ...o,
        parent: best,
        matches: best.matches + (o.onset >= 0 ? 1 : 0),
        cost: best.cost + Math.abs(o.position - cut),
        residual: best.residual + (o.onset >= 0 ? Math.abs(o.position - audio[o.onset]) : 0),
      };
      const tail = next.at(-1);
      if (tail && tail.position === n.position) {
        if (better(n, tail)) next[next.length - 1] = n;
      } else next.push(n);
    }
    previous = next;
  }
  let win = null;
  for (const n of previous) if (n.position + gap <= d && better(n, win)) win = n;
  if (!win) {
    const edges = [0, ...original, d],
      shortShots = [];
    for (let i = 1; i < edges.length; i++)
      if (edges[i] - edges[i - 1] < gap)
        shortShots.push({ shot: i, duration: (edges[i] - edges[i - 1]) / scale });
    return {
      feasible: false,
      reason: 'no-safe-layout',
      duration,
      cuts: [...cuts],
      rows: [],
      matched: 0,
      shortShots,
    };
  }
  const chosen = Array(original.length),
    used = new Set();
  let cur = win;
  for (let i = chosen.length - 1; i >= 0; i--) {
    chosen[i] = cur;
    if (cur.onset >= 0) used.add(cur.onset);
    cur = cur.parent;
  }
  const rows = chosen.map((n, i) => {
    const audit = audits[i];
    const reason =
      n.onset >= 0
        ? 'matched'
        : !audit.near
          ? 'no-onset'
          : !audit.eligible.length
            ? 'boundary-or-grid'
            : audit.eligible.every((j) => used.has(j))
              ? 'claimed'
              : 'minimum-spacing';
    return {
      original: original[i] / scale,
      revised: n.position / scale,
      onset: n.onset >= 0 ? audio[n.onset] / scale : null,
      shift: (n.position - original[i]) / scale,
      candidates: audit.near,
      reason,
    };
  });
  return {
    feasible: true,
    duration,
    cuts: rows.map((row) => row.revised),
    rows,
    matched: win.matches,
    totalShift: win.cost / scale,
    gridResidual: win.residual / scale,
  };
}

function basename(s) {
  return typeof s === 'string'
    ? s
        .replaceAll('\\', '/')
        .split('/')
        .at(-1)
        .replace(/[\x00-\x1f\x7f]/g, '')
        .slice(0, 256)
    : '';
}
export function parseCutReport(data, audioDuration) {
  const bare = Array.isArray(data);
  if (!bare && (!data || typeof data !== 'object'))
    throw TypeError('Expected a cut list or FrameQuarry report.');
  const duration = bare ? audioDuration : (data.duration ?? data.source?.duration ?? audioDuration);
  if (!micros(duration, 'duration')) throw RangeError('The video duration is required.');
  let cuts,
    labels = [];
  const source = basename(typeof data.source === 'string' ? data.source : data.source?.name);
  if (data.format === 'framequarry-review') {
    const review = Review.restore(JSON.stringify(data), { sourceName: source, duration });
    cuts = review.shots.slice(1).map((s) => s.start);
    labels = review.shots.map((s) => s.label);
  } else {
    const raw = bare ? data : (data.cuts ?? data.shots?.slice(1).map((s) => s.start));
    if (!Array.isArray(raw)) throw RangeError('A cuts or shots array is required.');
    cuts = raw.map((t) => (typeof t === 'object' && t !== null ? t.time : t));
    if (!bare && data.shots !== undefined) {
      if (!Array.isArray(data.shots) || data.shots.length !== cuts.length + 1)
        throw RangeError('Shot and cut counts disagree.');
      const boundaries = [0, ...cuts, duration];
      labels = data.shots.map((s, i) => {
        if (
          !s ||
          micros(s.start, 'shot start') !== micros(boundaries[i], 'cut') ||
          (s.end !== undefined && micros(s.end, 'shot end') !== micros(boundaries[i + 1], 'cut'))
        )
          throw RangeError('Shot boundaries disagree with cuts.');
        return s.label ?? s.title ?? '';
      });
    }
  }
  const times = ordered(cuts, 'cuts', 2000);
  if (times.some((x) => x <= 0 || x >= micros(duration, 'duration')))
    throw RangeError('All cuts must be inside the video.');
  if (labels.some((l) => typeof l !== 'string' || l.length > 256))
    throw RangeError('Invalid shot label.');
  const fps = bare ? null : (data.fps ?? null);
  if (fps !== null && (!Number.isFinite(fps) || fps < 1 || fps > 240))
    throw RangeError('Frame rate must be in 1–240 fps.');
  return {
    duration,
    cuts: times.map((t) => t / scale),
    labels: labels.length ? labels : Array(cuts.length + 1).fill(''),
    source,
    title: basename(data.title) || source || 'FrameQuarry',
    fps,
    inferredDuration: bare || (data.duration == null && data.source?.duration == null),
  };
}
export function labeledShots(report, cuts) {
  return buildShots(cuts, report.duration).map((s, i) => ({ ...s, label: report.labels[i] || '' }));
}
