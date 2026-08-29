import { test } from 'node:test';
import assert from 'node:assert/strict';
import { segmentCopyBuild } from '../ffmpeg/packager.js';

test('a segment copy seeks before the input and never re-encodes', () => {
  const args = segmentCopyBuild('C:\\v\\a.mp4', 6, 18, 'C:\\pkg\\medya\\seg-001.mp4').args;
  const ssIdx = args.indexOf('-ss');
  const iIdx = args.indexOf('-i');
  assert.ok(ssIdx >= 0 && ssIdx < iIdx, '-ss must come before -i: seeking after it decodes the whole head');
  assert.equal(args[ssIdx + 1], '6');
  assert.equal(args[iIdx + 1], 'C:\\v\\a.mp4');
  assert.ok(args.includes('-c') && args[args.indexOf('-c') + 1] === 'copy', 'packaging must be lossless');
  assert.equal(args[args.length - 1], 'C:\\pkg\\medya\\seg-001.mp4');
});

test('the copy is bounded by a duration, not by an end timestamp', () => {
  // -t is counted from the seek point; -to would be read against the source clock and
  // cut the copy short by exactly the seek amount.
  const args = segmentCopyBuild('C:\\v\\a.mp4', 6, 18, 'out.mp4').args;
  const tIdx = args.indexOf('-t');
  assert.ok(tIdx > 0);
  assert.equal(args[tIdx + 1], '18');
  assert.ok(!args.includes('-to'));
});

test('the duration is taken as given, not derived from the seek point', () => {
  // The caller computes it from the keyframe's DTS while the seek uses its PTS — the
  // two differ by the reorder depth, so the builder must not recompute one from the other.
  const args = segmentCopyBuild('C:\\v\\a.mp4', 6, 12.0667, 'out.mp4').args;
  assert.equal(args[args.indexOf('-t') + 1], '12.0667');
});

test('timestamps are rebased so the copy starts at zero', () => {
  const args = segmentCopyBuild('C:\\v\\a.mp4', 6, 18, 'out.mp4').args;
  const i = args.indexOf('-avoid_negative_ts');
  assert.ok(i > 0, 'without this the copy keeps source timestamps and starts at 6s');
  assert.equal(args[i + 1], 'make_zero');
});

test('video and audio travel, and a missing audio track is not an error', () => {
  const args = segmentCopyBuild('C:\\v\\a.mp4', 0, 5, 'out.mp4').args;
  const maps = args.reduce((acc, a, i) => (a === '-map' ? [...acc, args[i + 1]] : acc), []);
  assert.deepEqual(maps, ['0:v:0', '0:a?'], 'the ? keeps a silent source from failing the copy');
});

test('the build reports progress the way runFfmpeg expects', () => {
  const b = segmentCopyBuild('C:\\v\\a.mp4', 0, 5, 'out.mp4');
  assert.equal(b.mode, 'copy');
  assert.ok(b.args.includes('-progress'));
  assert.equal(b.args[b.args.indexOf('-progress') + 1], 'pipe:1');
});

test('fractional times keep their precision', () => {
  const args = segmentCopyBuild('C:\\v\\a.mp4', 12.5, 7.75, 'out.mp4').args;
  assert.equal(args[args.indexOf('-ss') + 1], '12.5');
  assert.equal(args[args.indexOf('-t') + 1], '7.75');
});
