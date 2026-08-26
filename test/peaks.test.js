import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reducePeaks } from '../src/model/peaks.js';

// Reference implementation = the exact algorithm previously in renderer.computePeaks.
function ref(bytes, n) {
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

function bytesOf(floats) { return new Uint8Array(new Float32Array(floats).buffer); }

test('reducePeaks matches the reference reduction', () => {
  const floats = [0, 0.5, -1, 0.25, -0.75, 0.9, -0.1, 0.33, 1, -0.2];
  const bytes = bytesOf(floats);
  assert.deepEqual(reducePeaks(bytes, 4), ref(bytes, 4));
  assert.deepEqual(reducePeaks(bytes, 900), ref(bytes, 900));
});

test('empty input → zeros', () => {
  assert.deepEqual(reducePeaks(new Uint8Array(0), 3), [0, 0, 0]);
});

test('normalized to peak 1', () => {
  const out = reducePeaks(bytesOf([0.2, -0.4, 0.1]), 1);
  assert.equal(Math.max(...out), 1);
});
