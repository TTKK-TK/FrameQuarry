const pad = (value, width = 2) => String(value).padStart(width, '0');

function roundedUnits(seconds, rate) {
  const units = Math.round(seconds * rate);
  if (!Number.isFinite(seconds) || seconds < 0 || !Number.isSafeInteger(units)) {
    throw new RangeError('Time must be a finite, non-negative value within the supported range.');
  }
  return units;
}

function clockParts(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds / 60) % 60;
  return [pad(hours), pad(minutes), pad(totalSeconds % 60)];
}

function millisecondTime(milliseconds, subtitle = false) {
  const parts = clockParts(Math.floor(milliseconds / 1000));
  if (!subtitle && parts[0] === '00') parts.shift();
  const separator = subtitle ? ',' : '.';
  return parts.join(':') + separator + pad(milliseconds % 1000, 3);
}

export function formatTime(seconds) {
  return millisecondTime(roundedUnits(seconds, 1000));
}

function validateShots(shots) {
  if (!Array.isArray(shots)) throw new TypeError('Expected an array of shots.');
  return Array.from(shots, (shot, index) => {
    if (!Number.isFinite(shot?.start) || !Number.isFinite(shot?.end) ||
        shot.start < 0 || shot.end <= shot.start) {
      throw new RangeError(`Shot ${index + 1} must have a non-negative start and a later end.`);
    }
    if (shot.label != null && typeof shot.label !== 'string') {
      throw new TypeError(`Shot ${index + 1} must use a text label.`);
    }
    const label = shot.label?.trim() ? shot.label : `Shot ${pad(index + 1, 3)}`;
    return { start: shot.start, end: shot.end, label };
  });
}

function escapeCSV(text) {
  // Quoting alone still lets Excel and LibreOffice evaluate a formula.
  const isFormula = /^[\t\r\n]|^[\s\u0000-\u001f]*[=+\-@＝＋－＠]/u.test(text);
  const value = isFormula ? "'" + text : text;
  return '"' + value.replaceAll('"', '""') + '"';
}

export function toCSV(shots) {
  const lines = ['shot,start_seconds,end_seconds,duration_seconds,label'];
  for (const [index, { start, end, label }] of validateShots(shots).entries()) {
    const duration = Number((end - start).toPrecision(15));
    lines.push([index + 1, start, end, duration, escapeCSV(label)].join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

function singleLine(text) {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu, ' ').trim();
}

function timedShots(shots, rate) {
  return validateShots(shots).map(({ start, end, label }, index) => {
    const first = roundedUnits(start, rate);
    const last = roundedUnits(end, rate);
    if (first === last) {
      throw new RangeError(`Shot ${index + 1} is too short to represent at this time resolution.`);
    }
    return { first, last, label };
  });
}

export function toSRT(shots) {
  return timedShots(shots, 1000).map(({ first, last, label }, index) => {
    const caption = singleLine(label).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return `${index + 1}\r\n${millisecondTime(first, true)} --> ${millisecondTime(last, true)}\r\n${caption}\r\n\r\n`;
  }).join('');
}

function editTimecode(frames, rate) {
  const seconds = Math.floor(frames / rate);
  if (seconds >= 86400) throw new RangeError('CMX 3600 timecodes must be less than 24 hours.');
  return [...clockParts(seconds), pad(frames % rate)].join(':');
}

export function toEDL(shots, { fps = 24, title = 'FrameQuarry', source = 'AX' } = {}) {
  if (!Number.isInteger(fps) || fps < 1 || fps > 99) {
    throw new RangeError('Non-drop EDL requires an integer frame rate from 1 to 99.');
  }
  const media = singleLine(source);
  const reel = (media.split(/[\\/]/u).pop() || '').replace(/\.[^.]+$/u, '')
    .toUpperCase().replace(/[^A-Z0-9_]/gu, '').slice(0, 8) || 'AX';
  const events = timedShots(shots, fps);
  if (events.length > 999) throw new RangeError('CMX 3600 supports at most 999 numbered events per list.');
  const lines = [`TITLE: ${singleLine(title)}`, 'FCM: NON-DROP FRAME', ''];
  let recordIn = 0;
  for (const [index, { first, last, label }] of events.entries()) {
    const recordOut = recordIn + (last - first);
    const times = [first, last, recordIn, recordOut].map(frame => editTimecode(frame, fps));
    lines.push(`${pad(index + 1, 3)}  ${reel.padEnd(8)} V     C        ${times.join(' ')}`);
    lines.push(`* FROM CLIP NAME: ${singleLine(label)}`);
    if (media && media !== 'AX') lines.push(`* SOURCE FILE: ${media}`);
    lines.push('');
    recordIn = recordOut;
  }
  return lines.join('\r\n') + '\r\n';
}

function rationalTime(value, rate) {
  return { OTIO_SCHEMA: 'RationalTime.1', value, rate };
}

function otioItem(schema, name) {
  return { OTIO_SCHEMA: schema, name, metadata: {}, effects: [], markers: [], enabled: true, source_range: null };
}

export function toOTIO(shots, { fps = 24, title = 'FrameQuarry', source = '' } = {}) {
  if (!Number.isFinite(fps) || fps <= 0) throw new RangeError('OTIO requires a positive, finite frame rate.');
  if (typeof source !== 'string' || typeof title !== 'string') throw new TypeError('Expected a text title and source.');
  const children = timedShots(shots, fps).map(({ first, last, label }) => {
    const media = { name: '', metadata: {}, available_range: null, available_image_bounds: null };
    return {
      ...otioItem('Clip.1', label),
      source_range: {
        OTIO_SCHEMA: 'TimeRange.1',
        start_time: rationalTime(first, fps),
        duration: rationalTime(last - first, fps),
      },
      media_reference: source
        ? { ...media, OTIO_SCHEMA: 'ExternalReference.1', target_url: source }
        : { ...media, OTIO_SCHEMA: 'MissingReference.1' },
    };
  });
  const track = { ...otioItem('Track.1', 'V1'), kind: 'Video', children };
  const timeline = {
    OTIO_SCHEMA: 'Timeline.1',
    name: title,
    metadata: {},
    global_start_time: rationalTime(0, fps),
    tracks: { ...otioItem('Stack.1', 'tracks'), children: [track] },
  };
  return JSON.stringify(timeline, null, 2) + '\n';
}
