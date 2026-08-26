import { test } from 'node:test';
import assert from 'node:assert/strict';
import { containBox } from '../src/ui/preview-geometry.js';

// Crop mode has to show the WHOLE source inside the stage. `.pv-stage` is
// overflow:hidden, so as soon as the clip's own move/zoom transform makes its box
// bigger than the stage, the crop frame's handles land outside the visible area and
// can't be grabbed. containBox is the box crop mode uses instead of that transform.

test('containBox: source matching the stage aspect fills it exactly', () => {
  assert.deepEqual(containBox(16 / 9, 640, 360), { left: 0, top: 0, width: 640, height: 360 });
});

test('containBox: portrait source pillarboxes inside a landscape stage', () => {
  const b = containBox(9 / 16, 640, 360);
  assert.equal(b.height, 360);
  assert.ok(Math.abs(b.width - 202.5) < 0.01);
  assert.ok(Math.abs(b.left - 218.75) < 0.01);
  assert.equal(b.top, 0);
});

test('containBox: source wider than the stage letterboxes', () => {
  const b = containBox(2, 640, 360);
  assert.equal(b.width, 640);
  assert.equal(b.height, 320);
  assert.equal(b.left, 0);
  assert.equal(b.top, 20);
});

test('containBox: the box never exceeds the stage', () => {
  for (const a of [0.2, 0.5625, 1, 1.777, 4, 21 / 9]) {
    const b = containBox(a, 800, 450);
    assert.ok(b.width <= 800 + 1e-9, `width ${b.width} > stage for aspect ${a}`);
    assert.ok(b.height <= 450 + 1e-9, `height ${b.height} > stage for aspect ${a}`);
    assert.ok(Math.abs(b.width / b.height - a) < 1e-6, `aspect drift for ${a}`);
  }
});

test('containBox: a bad aspect falls back to 16:9 instead of producing NaN', () => {
  for (const bad of [0, -1, NaN, undefined, Infinity]) {
    const b = containBox(bad, 640, 360);
    assert.ok(isFinite(b.width) && b.width > 0, `aspect ${bad} produced ${b.width}`);
    assert.ok(isFinite(b.height) && b.height > 0, `aspect ${bad} produced ${b.height}`);
  }
});
