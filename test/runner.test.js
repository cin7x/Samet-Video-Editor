import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProgress } from '../ffmpeg/runner.js';

test('parseProgress converts out_time_ms to percent of total', () => {
  // out_time_ms is microseconds in ffmpeg -progress; 6,000,000 = 6s
  assert.equal(parseProgress('out_time_ms=6000000', 12), 50);
});
test('parseProgress clamps to 100 and returns null for unrelated lines', () => {
  assert.equal(parseProgress('out_time_ms=99000000', 12), 100);
  assert.equal(parseProgress('frame=120', 12), null);
});
test('parseProgress returns 100 on progress=end', () => {
  assert.equal(parseProgress('progress=end', 12), 100);
});
