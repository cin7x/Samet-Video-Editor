import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseKeyframeTimes } from '../ffmpeg/keyframe-probe.js';

// `ffprobe -skip_frame nokey -select_streams v:0 -show_entries frame=pts_time -of csv=p=0`
// emits one pts per line. The first line often carries a trailing comma (csv writer quirk)
// and some containers emit "N/A" for a frame with no pts.

test('parseKeyframeTimes: parses ffprobe csv output into sorted seconds', () => {
  const out = '0.000000,\n4.000000\n8.000000\n12.000000\n';
  assert.deepEqual(parseKeyframeTimes(out), [0, 4, 8, 12]);
});

test('parseKeyframeTimes: drops N/A and blank lines', () => {
  const out = '0.000000,\nN/A\n\n2.500000\n';
  assert.deepEqual(parseKeyframeTimes(out), [0, 2.5]);
});

test('parseKeyframeTimes: sorts out-of-order input', () => {
  assert.deepEqual(parseKeyframeTimes('8\n0\n4\n'), [0, 4, 8]);
});

test('parseKeyframeTimes: empty / garbage input → empty list', () => {
  assert.deepEqual(parseKeyframeTimes(''), []);
  assert.deepEqual(parseKeyframeTimes('nope\n'), []);
  assert.deepEqual(parseKeyframeTimes(null), []);
});
