const minSegment = 0.001;
const numericTolerance = 1e-9;
const historyLimit = 64;
const shotLimit = 10_000;
const labelLimit = 256;
const fileSizeLimit = 8 * 1024 * 1024;

function validDuration(duration) {
  if (!Number.isFinite(duration) || duration < 0) throw new RangeError('Invalid source duration.');
}

function sourceBasename(sourceName) {
  if (typeof sourceName !== 'string') throw new TypeError('A source filename is required.');
  const name = sourceName.split(/[\\/]/).pop();
  if (!name.trim() || name === '.' || name === '..' || name.length > 512 || /[\u0000-\u001f\u007f]/u.test(name)) {
    throw new TypeError('Invalid source filename.');
  }
  return name;
}

function enoughRoom(left, right) {
  return right - left >= minSegment - numericTolerance;
}

function normalizedStarts(cuts, duration) {
  if (!Array.isArray(cuts)) throw new TypeError('Expected an array of cut times.');
  if (cuts.length > shotLimit) throw new RangeError('Too many cut marks.');
  if (duration === 0) return [];
  const starts = [0];
  const ordered = cuts.filter(t => Number.isFinite(t) && t > 0 && t < duration).sort((a, b) => a - b);
  for (const t of ordered) {
    if (enoughRoom(starts.at(-1), t) && enoughRoom(t, duration)) starts.push(t);
  }
  if (starts.length > shotLimit) throw new RangeError('Too many shots.');
  return starts;
}

function validLabel(label) {
  return typeof label === 'string' && label.length <= labelLimit && !/[\u0000-\u001f\u007f]/u.test(label);
}

function hasFields(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

/** An editable, contiguous shot list. Times are seconds and shot indices are zero-based. */
export class Review {
  #duration;
  #entries;
  #past = [];
  #future = [];

  constructor(duration, cuts = []) {
    validDuration(duration);
    this.#duration = duration;
    this.#entries = normalizedStarts(cuts, duration).map(start => ({ start, label: '' }));
  }

  get shots() {
    return this.#entries.map(({ start, label }, index) => ({
      start, end: this.#entries[index + 1]?.start ?? this.#duration, label,
    }));
  }

  get canUndo() { return this.#past.length > 0; }
  get canRedo() { return this.#future.length > 0; }

  /** Move existing boundaries as one undo operation; keep each shot's name. */
  retime(cuts) {
    if (!Array.isArray(cuts) || cuts.length !== this.#entries.length - 1) return false;
    const starts = [0, ...cuts];
    if (cuts.some((t, i) => !Number.isFinite(t) || !enoughRoom(starts[i], t)) ||
      !enoughRoom(starts.at(-1), this.#duration)) return false;
    return this.#apply(this.#entries.map((entry,i) => ({...entry,start:starts[i]})));
  }

  #apply(next) {
    if (next.length === this.#entries.length && next.every(({ start, label }, i) =>
      start === this.#entries[i].start && label === this.#entries[i].label)) return false;
    this.#past.push(this.#entries);
    if (this.#past.length > historyLimit) this.#past.shift();
    this.#entries = next;
    this.#future = [];
    return true;
  }

  /** The first half keeps its label; the new shot begins unlabeled. */
  split(time) {
    if (!Number.isFinite(time) || time <= 0 || time >= this.#duration || this.#entries.length >= shotLimit) return false;
    const next = this.#entries.findIndex(shot => shot.start >= time);
    const index = next === -1 ? this.#entries.length : next;
    if (!enoughRoom(this.#entries[index - 1].start, time) ||
        !enoughRoom(time, this.#entries[index]?.start ?? this.#duration)) return false;
    const entries = this.#entries.slice();
    entries.splice(index, 0, { start: time, label: '' });
    return this.#apply(entries);
  }

  /** Remove this shot's opening boundary and keep its predecessor's label. */
  merge(index) {
    if (!Number.isInteger(index) || index < 1 || index >= this.#entries.length) return false;
    const entries = this.#entries.slice();
    entries.splice(index, 1);
    return this.#apply(entries);
  }

  rename(index, label) {
    if (!Number.isInteger(index) || index < 0 || index >= this.#entries.length || !validLabel(label)) return false;
    const entries = this.#entries.slice();
    entries[index] = { start: entries[index].start, label: label.trim() };
    return this.#apply(entries);
  }

  replaceCuts(cuts) {
    const starts = normalizedStarts(cuts, this.#duration);
    let previous = 0;
    const next = starts.map(start => {
      while (previous < this.#entries.length && this.#entries[previous].start < start - numericTolerance) previous++;
      const prior = this.#entries[previous];
      return prior && Math.abs(prior.start - start) <= numericTolerance ? prior : { start, label: '' };
    });
    return this.#apply(next);
  }

  undo() {
    if (!this.canUndo) return false;
    this.#future.push(this.#entries);
    this.#entries = this.#past.pop();
    return true;
  }

  redo() {
    if (!this.canRedo) return false;
    this.#past.push(this.#entries);
    this.#entries = this.#future.pop();
    return true;
  }

  /** Save the source basename, duration and current decisions. No media data or history. */
  serialize(sourceName) {
    return JSON.stringify({
      format: 'framequarry-review', version: 1,
      source: { name: sourceBasename(sourceName), duration: this.#duration },
      shots: this.#entries,
    }, null, 2);
  }

  /** Load a review only for a named source with a matching duration (within 1 ms). */
  static restore(json, { sourceName, duration } = {}) {
    validDuration(duration);
    const filename = sourceBasename(sourceName);
    if (typeof json !== 'string' || json.length > fileSizeLimit) throw new TypeError('Invalid review file size or type.');
    const data = JSON.parse(json);
    if (!hasFields(data, ['format', 'version', 'source', 'shots']) || data.format !== 'framequarry-review' || data.version !== 1) {
      throw new Error('Unsupported review file format or version.');
    }
    if (!hasFields(data.source, ['name', 'duration']) || !Array.isArray(data.shots) || data.shots.length > shotLimit) {
      throw new Error('Malformed review file.');
    }
    validDuration(data.source.duration);
    if (data.source.name !== filename || Math.abs(data.source.duration - duration) > minSegment + numericTolerance ||
        (data.source.duration === 0) !== (duration === 0)) {
      throw new Error('This review belongs to a different source filename or duration.');
    }
    if ((duration === 0) !== (data.shots.length === 0)) throw new Error('Invalid shot list for this duration.');
    let previous;
    const entries = data.shots.map((shot, i) => {
      if (!hasFields(shot, ['start', 'label']) || !Number.isFinite(shot.start) || !validLabel(shot.label) ||
          (i === 0 ? shot.start !== 0 : !enoughRoom(previous, shot.start))) {
        throw new Error('Invalid shot boundary or label.');
      }
      previous = shot.start;
      return { start: shot.start, label: shot.label };
    });
    if (entries.length > 1 && !enoughRoom(previous, Math.min(duration, data.source.duration))) {
      throw new Error('The final shot is too short or extends beyond the source.');
    }
    const result = new Review(duration);
    result.#entries = entries;
    return result;
  }
}
