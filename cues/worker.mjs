import { decodeWav, encodeWav, WAV_LIMITS } from './wav.mjs';
import { detectOnsets } from './onsets.mjs';
import { alignCuts } from './alignment.mjs';
let onsets;
self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'load') {
      if (m.file.size > WAV_LIMITS.fileBytes) throw RangeError('音频超过 96 MiB。');
      const track = decodeWav(await m.file.arrayBuffer()),
        result = detectOnsets(track.channels, track.sampleRate);
      onsets = result.onsets.map((o) => o.time);
      const bytes = encodeWav(track.channels, track.sampleRate);
      self.postMessage(
        {
          id: m.id,
          ok: true,
          result: { ...result, bytes, sampleRate: track.sampleRate, channels: track.channelCount },
        },
        [bytes.buffer, result.wave.buffer],
      );
    } else if (m.type === 'align' && onsets) {
      self.postMessage({ id: m.id, ok: true, result: alignCuts(m.cuts, onsets, m.duration, m.options) });
    } else throw Error('请先载入音轨。');
  } catch (e) {
    self.postMessage({ id: m.id, ok: false, error: e.message });
  }
};
