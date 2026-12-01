// Portable, uniformly sampled RGB-layout and histogram descriptors from FFmpeg.
// Using DataView makes the little-endian on-disk encoding explicit.
const header = 32,
  features = 60,
  maxFrames = 36000,
  magic = 0x46515331;
function valid(count, rate, duration) {
  return (
    Number.isInteger(count) &&
    count > 0 &&
    count <= maxFrames &&
    Number.isFinite(rate) &&
    rate > 0 &&
    rate <= 60 &&
    Number.isFinite(duration) &&
    duration > 0 &&
    (count - 1) / rate < duration + 1e-8 &&
    duration - count / rate < 1 / rate + 1e-8
  );
}
export function encodeSamples(samples, rate, duration) {
  if (!valid(samples.length, rate, duration)) throw RangeError('Invalid sample geometry.');
  const bytes = new Uint8Array(header + samples.length * features * 4),
    v = new DataView(bytes.buffer);
  v.setUint32(0, magic);
  v.setUint16(4, 1, true);
  v.setUint16(6, features, true);
  v.setUint32(8, samples.length, true);
  v.setFloat64(16, rate, true);
  v.setFloat64(24, duration, true);
  let off = header;
  for (const [i, f] of samples.entries()) {
    if (Math.abs(f.time - i / rate) > 1e-6 || f.signature?.length !== features)
      throw RangeError('Expected uniform 60-component signatures.');
    for (const a of f.signature) {
      if (!Number.isFinite(a) || a < 0 || a > 1.00001) throw RangeError('Invalid signature component.');
      v.setFloat32(off, a, true);
      off += 4;
    }
  }
  return bytes;
}
export function decodeSamples(bytes) {
  if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
  if (!(bytes instanceof Uint8Array) || bytes.length < header)
    throw TypeError('Truncated signature file.');
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = v.getUint32(8, true),
    sampleRate = v.getFloat64(16, true),
    duration = v.getFloat64(24, true);
  if (
    v.getUint32(0) !== magic ||
    v.getUint16(4, true) !== 1 ||
    v.getUint16(6, true) !== features ||
    !valid(count, sampleRate, duration) ||
    bytes.length !== header + count * features * 4
  )
    throw RangeError('Invalid signature file.');
  let off = header;
  const samples = [];
  for (let i = 0; i < count; i++) {
    const signature = new Float32Array(features);
    for (let j = 0; j < features; j++) {
      const a = v.getFloat32(off, true);
      if (!Number.isFinite(a) || a < 0 || a > 1.00001) throw RangeError('Invalid signature component.');
      signature[j] = a;
      off += 4;
    }
    samples.push({ time: i / sampleRate, signature });
  }
  return { duration, sampleRate, samples };
}
