import { test } from 'node:test';
import assert from 'node:assert/strict';
import { easeFraction } from '../src/model/easing.js';

test('easeFraction: linear is identity', () => {
  assert.equal(easeFraction('linear', 0.3), 0.3);
});
test('easeFraction: endpoints are fixed for every mode', () => {
  for (const m of ['linear', 'easeIn', 'easeOut', 'easeInOut', 'smoothstep']) {
    assert.ok(Math.abs(easeFraction(m, 0) - 0) < 1e-12, `${m} f=0`);
    assert.ok(Math.abs(easeFraction(m, 1) - 1) < 1e-12, `${m} f=1`);
  }
});
test('easeFraction: easeIn quarter = 0.0625', () => {
  assert.ok(Math.abs(easeFraction('easeIn', 0.25) - 0.0625) < 1e-12);
});
test('easeFraction: smoothstep midpoint = 0.5', () => {
  assert.ok(Math.abs(easeFraction('smoothstep', 0.5) - 0.5) < 1e-12);
});
test('easeFraction: unknown/missing mode falls back to linear', () => {
  assert.equal(easeFraction(undefined, 0.3), 0.3);
  assert.equal(easeFraction('bogus', 0.7), 0.7);
});

import { easeExpr } from '../src/model/easing.js';

// Minimal evaluator for the ffmpeg ops we emit (only + - * / and parens, var F).
function evalExpr(expr, F) {
  const js = expr
    .replace(/\blt\(([^,]+),([^)]+)\)/g, '(($1)<($2)?1:0)')
    .replace(/\bF\b/g, `(${F})`);
  // eslint-disable-next-line no-new-func
  return Function(`return (${js});`)();
}

test('easeExpr: matches easeFraction at sampled points (parity)', () => {
  for (const m of ['linear', 'easeIn', 'easeOut', 'easeInOut', 'smoothstep']) {
    for (let i = 0; i <= 10; i++) {
      const f = i / 10;
      const expr = easeExpr(m, 'F');
      const got = evalExpr(expr, f);
      const want = easeFraction(m, f);
      assert.ok(Math.abs(got - want) < 1e-9, `${m} f=${f}: expr ${got} != num ${want}`);
    }
  }
});

import { sampleSpeedMap, srcTimeAt } from '../src/model/easing.js';

test('sampleSpeedMap: constant 0.5x → source advances at half rate', () => {
  const kfs = [{ t: 0, v: 0.5 }, { t: 2, v: 0.5 }];
  const map = sampleSpeedMap(kfs, 2, 0.5);
  assert.ok(Math.abs(map.totalSrcOffset - 1) < 1e-6, `got ${map.totalSrcOffset}`);
});
test('srcTimeAt: constant 2x → source at double the output offset', () => {
  const kfs = [{ t: 0, v: 2 }, { t: 1, v: 2 }];
  const map = sampleSpeedMap(kfs, 1, 0.5);
  assert.ok(Math.abs(srcTimeAt(map, 0.5) - 1.0) < 1e-6);
});
test('sampleSpeedMap: monotonic non-decreasing tSrcOffset', () => {
  const kfs = [{ t: 0, v: 1 }, { t: 0.3, v: 0.25, ease: 'easeInOut' }, { t: 0.6, v: 1, ease: 'easeInOut' }];
  const map = sampleSpeedMap(kfs, 0.6, 0.03);
  for (let i = 1; i < map.points.length; i++) {
    assert.ok(map.points[i].tSrcOffset >= map.points[i - 1].tSrcOffset - 1e-12, 'monotonic');
  }
});

import { srcOffsetForOutput } from '../src/model/easing.js';
test('srcOffsetForOutput: constant 2x → output consumes double the source', () => {
  assert.ok(Math.abs(srcOffsetForOutput([{ t: 0, v: 2 }, { t: 100, v: 2 }], 1) - 2) < 1e-3);
});
test('srcOffsetForOutput: constant 0.5x → output consumes half the source', () => {
  assert.ok(Math.abs(srcOffsetForOutput([{ t: 0, v: 0.5 }, { t: 100, v: 0.5 }], 2) - 1) < 1e-3);
});
test('srcOffsetForOutput: zero/negative output → 0', () => {
  assert.equal(srcOffsetForOutput([{ t: 0, v: 1 }], 0), 0);
  assert.equal(srcOffsetForOutput([{ t: 0, v: 1 }], -1), 0);
});

import { buildSpeedTimemap } from '../src/model/easing.js';

test('buildSpeedTimemap: constant-speed clip collapses to few points (no setpts blowup)', () => {
  // 30s constant 1x: without coalescing this was ~1000 points → multi-KB nested-if setpts that
  // overran the OS command-line limit. Collinear collapse must reduce it to a handful.
  const m = buildSpeedTimemap([{ t: 0, v: 1 }, { t: 100, v: 1 }], 30);
  assert.ok(m.points.length <= 8, `expected few points, got ${m.points.length}`);
  assert.ok(Math.abs(m.outDur - 30) < 1e-2, `outDur ${m.outDur}`);
  assert.ok(Math.abs(m.points[m.points.length - 1].tSrcOffset - 30) < 1e-2);
});
test('buildSpeedTimemap: short ramp on a long clip stays bounded', () => {
  const kfs = [{ t: 0, v: 1 }, { t: 0.5, v: 0.25, ease: 'easeInOut' }, { t: 1, v: 1, ease: 'easeInOut' }, { t: 100, v: 1 }];
  const m = buildSpeedTimemap(kfs, 30);
  assert.ok(m.points.length < 120, `ramp+flat should stay small, got ${m.points.length}`);
});
test('buildSpeedTimemap: eased ramp keeps curve fidelity (not flattened to a line)', () => {
  const m = buildSpeedTimemap([{ t: 0, v: 1 }, { t: 1, v: 0.25, ease: 'easeInOut' }], 1);
  assert.ok(m.points.length >= 8, `eased curve should keep points, got ${m.points.length}`);
});

test('buildSpeedTimemap: constant 0.5x consumes srcDur and doubles output', () => {
  const m = buildSpeedTimemap([{ t: 0, v: 0.5 }, { t: 100, v: 0.5 }], 1); // 1s source @0.5x → 2s out
  assert.ok(Math.abs(m.outDur - 2) < 1e-3, `outDur ${m.outDur}`);
  assert.ok(Math.abs(m.points[m.points.length - 1].tSrcOffset - 1) < 1e-6, 'consumes exactly srcDur');
});
test('buildSpeedTimemap: constant 2x halves output', () => {
  const m = buildSpeedTimemap([{ t: 0, v: 2 }, { t: 100, v: 2 }], 2); // 2s source @2x → 1s out
  assert.ok(Math.abs(m.outDur - 1) < 1e-3, `outDur ${m.outDur}`);
});
