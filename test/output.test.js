import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outputDims, ratioToCss, RATIOS, nearestRatio, ensureOutputExt } from '../src/model/output.js';

test('outputDims returns correct dims for 9:16', () => {
  const d = outputDims('9:16');
  assert.deepEqual(d, { width: 1080, height: 1920 });
});

test('outputDims returns correct dims for 1:1', () => {
  const d = outputDims('1:1');
  assert.deepEqual(d, { width: 1080, height: 1080 });
});

test('outputDims falls back to 16:9 for unknown ratio', () => {
  const d = outputDims('unknown');
  assert.deepEqual(d, { width: 1920, height: 1080 });
});

test('outputDims falls back to 16:9 for undefined', () => {
  const d = outputDims(undefined);
  assert.deepEqual(d, { width: 1920, height: 1080 });
});

test('ratioToCss converts 9:16 to 9/16', () => {
  assert.equal(ratioToCss('9:16'), '9/16');
});

test('ratioToCss converts 16:9 to 16/9', () => {
  assert.equal(ratioToCss('16:9'), '16/9');
});

test('ratioToCss converts 1:1 to 1/1', () => {
  assert.equal(ratioToCss('1:1'), '1/1');
});

test('RATIOS contains all 5 presets', () => {
  assert.deepEqual(RATIOS, ['16:9', '9:16', '1:1', '4:5', '4:3']);
});

test('nearestRatio: exact landscape 1920x1080 → 16:9', () => {
  assert.equal(nearestRatio(1920, 1080), '16:9');
});

test('nearestRatio: exact portrait 1080x1920 → 9:16', () => {
  assert.equal(nearestRatio(1080, 1920), '9:16');
});

test('nearestRatio: square 1080x1080 → 1:1', () => {
  assert.equal(nearestRatio(1080, 1080), '1:1');
});

test('nearestRatio: tall phone 1170x2532 snaps to nearest 9:16', () => {
  assert.equal(nearestRatio(1170, 2532), '9:16');
});

test('nearestRatio: 1080x1350 → 4:5', () => {
  assert.equal(nearestRatio(1080, 1350), '4:5');
});

test('nearestRatio: 1440x1080 → 4:3', () => {
  assert.equal(nearestRatio(1440, 1080), '4:3');
});

test('nearestRatio: invalid dims → null', () => {
  assert.equal(nearestRatio(0, 1080), null);
  assert.equal(nearestRatio(1920, 0), null);
  assert.equal(nearestRatio(undefined, undefined), null);
});

// ---------------------------------------------------------------------------
// ensureOutputExt — ffmpeg picks the muxer from the output extension alone.
// ---------------------------------------------------------------------------

// The reported failure verbatim: the user retyped the save-dialog filename as "sametss"
// and every tier of the export fallback ladder died on "Unable to choose an output format".
test('ensureOutputExt appends the extension when the user typed none', () => {
  assert.equal(ensureOutputExt('C:\\Users\\y\\Downloads\\sametss', 'mp4'), 'C:\\Users\\y\\Downloads\\sametss.mp4');
  assert.equal(ensureOutputExt('/home/y/sametss', 'mp4'), '/home/y/sametss.mp4');
});

test('ensureOutputExt leaves a correct extension alone (any case)', () => {
  assert.equal(ensureOutputExt('C:\\out\\clip.mp4', 'mp4'), 'C:\\out\\clip.mp4');
  assert.equal(ensureOutputExt('C:\\out\\clip.MP4', 'mp4'), 'C:\\out\\clip.MP4');
  assert.equal(ensureOutputExt('C:\\out\\sound.wav', '.wav'), 'C:\\out\\sound.wav');
});

test('ensureOutputExt appends when the typed extension is the wrong container', () => {
  // ffmpeg would otherwise pick the mp3 muxer for a video export and die on the video stream.
  assert.equal(ensureOutputExt('C:\\out\\clip.mp3', 'mp4'), 'C:\\out\\clip.mp3.mp4');
});

test('ensureOutputExt is not fooled by dots in the directory or a leading-dot name', () => {
  assert.equal(ensureOutputExt('C:\\my.videos\\sametss', 'mp4'), 'C:\\my.videos\\sametss.mp4');
  assert.equal(ensureOutputExt('C:\\out\\.samet', 'mp4'), 'C:\\out\\.samet.mp4');
  // Pins the basename split to BOTH separators: reading the whole path instead would take
  // the leading dot of this name for a real extension and skip the append.
  assert.equal(ensureOutputExt('C:\\out\\.mp4', 'mp4'), 'C:\\out\\.mp4.mp4');
});
