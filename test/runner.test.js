import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProgress, summarizeFfmpegError } from '../ffmpeg/runner.js';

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

// ---------------------------------------------------------------------------
// summarizeFfmpegError — ffmpeg prints one banner block per input, so a raw stderr
// tail buries the single line that says why the run died. A 53-input project showed
// webp input headers in the error dialog while the real cause scrolled past, and the
// user blamed the image they had just added.
// ---------------------------------------------------------------------------

const REAL_STDERR = `Input #51, webp_pipe, from 'C:\\Users\\y\\OneDrive\\Masaustu\\Cat.jpg.webp':
  Duration: N/A, bitrate: N/A
  Stream #51:0: Video: webp, yuv420p(tv, bt470bg/unknown/unknown), 960x1282, 25 fps, 25 tbr, 25 tbn
Input #52, webp_pipe, from 'C:\\Users\\y\\OneDrive\\Masaustu\\Cat.jpg.webp':
  Duration: N/A, bitrate: N/A
  Stream #52:0: Video: webp, yuv420p(tv, bt470bg/unknown/unknown), 960x1282, 25 fps, 25 tbr, 25 tbn
[AVFormatContext @ 000001a9096bae40] Unable to choose an output format for 'C:\\Users\\y\\Downloads\\sametss'; use a standard extension for the filename or specify the format manually.
[out#0 @ 000001a9086bab40] Error initializing the muxer for C:\\Users\\y\\Downloads\\sametss: Invalid argument
Error opening output file C:\\Users\\y\\Downloads\\sametss.
Error opening output files: Invalid argument`;

test('summarizeFfmpegError leads with the fatal line, not the input banner', () => {
  const s = summarizeFfmpegError(REAL_STDERR);
  assert.match(s.split('\n')[0], /Unable to choose an output format/);
  assert.doesNotMatch(s, /webp_pipe/, 'input banner must not survive into the summary');
  assert.doesNotMatch(s, /Stream #5/, 'stream headers must not survive into the summary');
});

test('summarizeFfmpegError strips the [component @ 0x...] prefix', () => {
  const s = summarizeFfmpegError(REAL_STDERR);
  assert.doesNotMatch(s, /AVFormatContext @/);
});

test('summarizeFfmpegError caps how many fatal lines it keeps', () => {
  assert.ok(summarizeFfmpegError(REAL_STDERR).split('\n').length <= 3);
});

test('summarizeFfmpegError falls back to the raw tail when nothing matches', () => {
  const noise = 'frame= 100 fps=25 q=28.0 size=1024kB\nframe= 200 fps=25 q=28.0 size=2048kB';
  assert.equal(summarizeFfmpegError(noise), noise);
});

test('summarizeFfmpegError surfaces a full disk', () => {
  const s = summarizeFfmpegError('Input #0, mov,mp4, from a.mp4:\n  Duration: 00:18:02.00\nav_interleaved_write_frame(): No space left on device\nConversion failed!');
  assert.match(s, /No space left on device/);
});

test('summarizeFfmpegError handles empty stderr', () => {
  assert.equal(summarizeFfmpegError(''), '');
  assert.equal(summarizeFfmpegError(null), '');
});
