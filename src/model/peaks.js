// Reduce raw f32le mono PCM bytes to `n` normalized peaks (max-abs per bucket, scaled to
// the global peak). Exact port of the former renderer computePeaks so waveforms are
// byte-for-byte identical. `bytes` may be a Uint8Array/Buffer; a fresh slice guarantees
// 4-byte alignment for the Float32Array view.
export function reducePeaks(bytes, n) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const copy = u8.slice();
  const f32 = new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / 4));
  const out = new Array(n).fill(0);
  const total = f32.length;
  if (!total) return out;
  let max = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i / n) * total);
    const b = Math.max(a + 1, Math.floor(((i + 1) / n) * total));
    let m = 0;
    for (let j = a; j < b && j < total; j++) { const v = Math.abs(f32[j]); if (v > m) m = v; }
    out[i] = m; if (m > max) max = m;
  }
  if (max > 0) for (let i = 0; i < n; i++) out[i] = out[i] / max;
  return out;
}
