import { formatTime } from './exports.mjs';

const shotsPerPage = 24;
const sans = '"Segoe UI", "Microsoft YaHei", sans-serif';
const mono = 'Consolas, "SFMono-Regular", monospace';
const ink = '#f4f0e9';
const muted = '#a9aaa5';
const accent = '#f4bf76';

export function countSheetPages(shotsOrCount) {
  const count = Array.isArray(shotsOrCount) ? shotsOrCount.length : shotsOrCount;
  if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('Expected a non-negative shot count.');
  return Math.ceil(count / shotsPerPage);
}

function fitText(context, text, maxWidth) {
  if (context.measureText(text).width <= maxWidth) return text;
  const characters = Array.from(text);
  let low = 0;
  let high = characters.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (context.measureText(characters.slice(0, mid).join('') + '…').width <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return characters.slice(0, low).join('') + '…';
}

async function paintThumbnail(context, thumbnail, x, y, width, height) {
  context.fillStyle = '#202322';
  context.fillRect(x, y, width, height);
  if (typeof thumbnail === 'string' && /^data:image\/(?:jpeg|png|webp|gif|avif|bmp);base64,/iu.test(thumbnail)) {
    const image = new Image();
    image.src = thumbnail;
    try {
      await image.decode();
      // Keep the whole composition in view, including portrait and wide footage.
      const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight);
      const drawWidth = image.naturalWidth * scale;
      const drawHeight = image.naturalHeight * scale;
      context.drawImage(image, x + (width - drawWidth) / 2, y + (height - drawHeight) / 2, drawWidth, drawHeight);
      return;
    } catch {
      // An unreadable frame still gets its own labeled cell.
    }
  }
  context.fillStyle = muted;
  context.font = `16px ${sans}`;
  context.textAlign = 'center';
  context.fillText('无缩略图', x + width / 2, y + height / 2 + 5);
  context.textAlign = 'left';
}

export async function makeContactSheet(shots, { title = '镜头联系表', page = 1 } = {}) {
  if (!Array.isArray(shots)) throw new TypeError('Expected an array of shots.');
  const pages = countSheetPages(shots);
  if (pages === 0) throw new RangeError('Add a shot before creating a contact sheet.');
  if (!Number.isInteger(page) || page < 1 || page > pages) throw new RangeError('Contact sheet page is out of range.');
  if (typeof title !== 'string') throw new TypeError('Expected a text title.');

  const first = (page - 1) * shotsPerPage;
  const items = shots.slice(first, first + shotsPerPage);
  const columns = items.length === 1 ? 1 : items.length <= 4 ? 2 : items.length <= 9 ? 3 : 4;
  const cellWidth = [0, 640, 480, 400, 360][columns];
  const photoHeight = Math.round(cellWidth * 9 / 16);
  const cellHeight = photoHeight + 82;
  const margin = 40;
  const gutter = 20;
  const gridTop = 142;
  const rows = Math.ceil(items.length / columns);
  const canvas = document.createElement('canvas');
  canvas.width = margin * 2 + columns * cellWidth + (columns - 1) * gutter;
  canvas.height = gridTop + rows * cellHeight + (rows - 1) * gutter + margin;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Canvas 2D is unavailable in this browser.');

  context.fillStyle = '#121514';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = accent;
  context.fillRect(margin, 33, 7, 17);
  context.font = `600 16px ${mono}`;
  context.fillText('FRAMEQUARRY', margin + 16, 47);
  context.textAlign = 'right';
  context.fillStyle = muted;
  context.font = `15px ${mono}`;
  context.fillText(`SHOTS ${first + 1}–${first + items.length} / ${shots.length}    PAGE ${page}/${pages}`, canvas.width - margin, 46);
  context.textAlign = 'left';
  context.fillStyle = ink;
  context.font = `600 38px ${sans}`;
  context.fillText(fitText(context, title.trim() || '镜头联系表', canvas.width - margin * 2), margin, 101);
  context.fillStyle = '#3a403c';
  context.fillRect(margin, 119, canvas.width - margin * 2, 1);

  for (const [i, shot] of items.entries()) {
    const number = first + i + 1;
    const x = margin + (i % columns) * (cellWidth + gutter);
    const y = gridTop + Math.floor(i / columns) * (cellHeight + gutter);
    const start = formatTime(shot.start);
    const end = formatTime(shot.end);
    await paintThumbnail(context, shot.thumbnail, x, y, cellWidth, photoHeight);
    context.fillStyle = '#1d211f';
    context.fillRect(x, y + photoHeight, cellWidth, cellHeight - photoHeight);
    context.fillStyle = accent;
    context.font = `600 15px ${mono}`;
    const identifier = `#${String(number).padStart(3, '0')}`;
    context.fillText(identifier, x + 14, y + photoHeight + 31);
    const labelX = 26 + context.measureText(identifier).width;
    context.fillStyle = ink;
    context.font = `600 21px ${sans}`;
    const label = typeof shot.label === 'string' && shot.label.trim() ? shot.label.trim() : `镜头 ${number}`;
    context.fillText(fitText(context, label, cellWidth - labelX - 14), x + labelX, y + photoHeight + 32);
    context.fillStyle = muted;
    context.font = `16px ${mono}`;
    context.fillText(`${start}  →  ${end}`, x + 14, y + photoHeight + 61);
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not encode the contact sheet.')), 'image/png');
  });
}
