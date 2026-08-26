import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timeToX, xToTime, dropIndex } from '../src/ui/timeline-geometry.js';
import { availableResolutions } from '../src/ui/resolutions.js';

test('time/x conversions are inverse', () => {
  assert.equal(timeToX(5, 20), 100);
  assert.equal(xToTime(100, 20), 5);
});

test('dropIndex picks insertion slot from x and clip widths', () => {
  const widths = [100, 100, 100];
  assert.equal(dropIndex(40, widths), 0);
  assert.equal(dropIndex(160, widths), 1);
  assert.equal(dropIndex(999, widths), 3);
});

test('availableResolutions locks targets above source height', () => {
  const r = availableResolutions(1080);
  const byLabel = Object.fromEntries(r.map((x) => [x.label, x.locked]));
  assert.equal(byLabel['4K'], true);
  assert.equal(byLabel['1080p'], false);
  assert.equal(byLabel['720p'], false);
});
