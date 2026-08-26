import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpolate, hasKf, setKeyframe, clearKeyframes, removeKeyframeAt } from '../src/model/keyframes.js';

test('interpolate: empty/null → null', () => {
  assert.equal(interpolate(null, 0.5), null);
  assert.equal(interpolate([], 0.5), null);
});

test('interpolate: single kf → constant regardless of t', () => {
  const kfs = [{ t: 0, v: 42 }];
  assert.equal(interpolate(kfs, -1), 42);
  assert.equal(interpolate(kfs, 0), 42);
  assert.equal(interpolate(kfs, 99), 42);
});

test('interpolate: t below first kf → first value (clamp)', () => {
  const kfs = [{ t: 1, v: 10 }, { t: 3, v: 30 }];
  assert.equal(interpolate(kfs, 0), 10);
});

test('interpolate: t at first kf → first value', () => {
  const kfs = [{ t: 1, v: 10 }, { t: 3, v: 30 }];
  assert.equal(interpolate(kfs, 1), 10);
});

test('interpolate: t at last kf → last value', () => {
  const kfs = [{ t: 1, v: 10 }, { t: 3, v: 30 }];
  assert.equal(interpolate(kfs, 3), 30);
});

test('interpolate: t beyond last kf → last value (clamp)', () => {
  const kfs = [{ t: 1, v: 10 }, { t: 3, v: 30 }];
  assert.equal(interpolate(kfs, 99), 30);
});

test('interpolate: midpoint is linear', () => {
  const kfs = [{ t: 0, v: 0 }, { t: 2, v: 1 }];
  assert.ok(Math.abs(interpolate(kfs, 1) - 0.5) < 1e-9, 'midpoint should be 0.5');
});

test('interpolate: quarter point', () => {
  const kfs = [{ t: 0, v: 0 }, { t: 4, v: 1 }];
  assert.ok(Math.abs(interpolate(kfs, 1) - 0.25) < 1e-9);
});

test('interpolate: three kfs piecewise', () => {
  const kfs = [{ t: 0, v: 0 }, { t: 1, v: 1 }, { t: 3, v: 0 }];
  assert.ok(Math.abs(interpolate(kfs, 0.5) - 0.5) < 1e-9, 'first segment mid');
  assert.ok(Math.abs(interpolate(kfs, 2) - 0.5) < 1e-9, 'second segment mid');
});

test('hasKf: false when no keyframes', () => {
  assert.equal(hasKf({ keyframes: {} }, 'x'), false);
  assert.equal(hasKf({ keyframes: { x: [] } }, 'x'), false);
  assert.equal(hasKf({}, 'x'), false);
});

test('hasKf: true when keyframes present', () => {
  assert.equal(hasKf({ keyframes: { x: [{ t: 0, v: 0 }] } }, 'x'), true);
});

test('setKeyframe: inserts into empty prop', () => {
  const result = setKeyframe({}, 'x', 1.0, 0.5);
  assert.deepEqual(result.x, [{ t: 1, v: 0.5 }]);
});

test('setKeyframe: appends and sorts', () => {
  const kfs = { x: [{ t: 2, v: 0.8 }] };
  const result = setKeyframe(kfs, 'x', 0.5, 0.1);
  assert.equal(result.x[0].t, 0.5);
  assert.equal(result.x[1].t, 2);
});

test('setKeyframe: replaces existing kf at same t (within 1e-3)', () => {
  const kfs = { x: [{ t: 1.0, v: 0.5 }] };
  const result = setKeyframe(kfs, 'x', 1.0, 0.9);
  assert.equal(result.x.length, 1);
  assert.equal(result.x[0].v, 0.9);
});

test('setKeyframe: does not mutate input', () => {
  const kfs = { x: [{ t: 1, v: 0.5 }] };
  const original = JSON.stringify(kfs);
  setKeyframe(kfs, 'x', 2, 0.9);
  assert.equal(JSON.stringify(kfs), original);
});

test('clearKeyframes: clears specific prop', () => {
  const kfs = { x: [{ t: 0, v: 0 }], y: [{ t: 0, v: 0 }] };
  const result = clearKeyframes(kfs, 'x');
  assert.ok(!result.x);
  assert.ok(result.y);
});

test('clearKeyframes: clears all when no prop given', () => {
  const kfs = { x: [{ t: 0, v: 0 }], y: [{ t: 0, v: 0 }] };
  const result = clearKeyframes(kfs);
  assert.deepEqual(result, {});
});

test('removeKeyframeAt: removes the keyframe at t (within epsilon)', () => {
  const kf = { scale: [{ t: 0, v: 1 }, { t: 1, v: 1.5 }, { t: 2, v: 1 }] };
  const out = removeKeyframeAt(kf, 'scale', 1);
  assert.deepEqual(out.scale, [{ t: 0, v: 1 }, { t: 2, v: 1 }]);
});

test('removeKeyframeAt: deletes the prop key when it becomes empty (not a stale [])', () => {
  const kf = { scale: [{ t: 0, v: 1 }] };
  const out = removeKeyframeAt(kf, 'scale', 0);
  assert.equal('scale' in out, false);
  assert.equal(hasKf({ keyframes: out }, 'scale'), false);
});

test('removeKeyframeAt: does not mutate input', () => {
  const kf = { scale: [{ t: 0, v: 1 }, { t: 1, v: 2 }] };
  removeKeyframeAt(kf, 'scale', 1);
  assert.equal(kf.scale.length, 2);
});

test('interpolate: easeIn on segment bends the value (b.ease)', () => {
  const kfs = [{ t: 0, v: 0 }, { t: 4, v: 1, ease: 'easeIn' }];
  // f=0.25 → easeIn → 0.0625
  assert.ok(Math.abs(interpolate(kfs, 1) - 0.0625) < 1e-9);
});
test('interpolate: no ease field stays linear (back-compat)', () => {
  const kfs = [{ t: 0, v: 0 }, { t: 4, v: 1 }];
  assert.ok(Math.abs(interpolate(kfs, 1) - 0.25) < 1e-9);
});
