import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapValue, snapClipStart } from '../src/ui/timeline-geometry.js';

test('snapValue snaps within threshold', () => {
  assert.equal(snapValue(10.2, [10, 20], 0.5), 10);
});
test('snapValue does not snap outside threshold', () => {
  assert.equal(snapValue(10.8, [10, 20], 0.5), 10.8);
});
test('snapValue picks nearest of multiple targets', () => {
  assert.equal(snapValue(19.9, [10, 20], 0.5), 20);
});

test('snapClipStart snaps left edge to a target', () => {
  // start 9.8, target 10 within 0.5 -> start becomes 10
  assert.equal(snapClipStart(9.8, 5, [10, 30], 0.5), 10);
});
test('snapClipStart snaps right edge to a target', () => {
  // end = 24.8+5 = 29.8, target 30 within 0.5 -> start becomes 25
  assert.equal(snapClipStart(24.8, 5, [10, 30], 0.5), 25);
});
test('snapClipStart returns desired (clamped >=0) when nothing snaps', () => {
  assert.equal(snapClipStart(50, 5, [10, 30], 0.5), 50);
  assert.equal(snapClipStart(-3, 5, [], 0.5), 0);
});
