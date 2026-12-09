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

// ---------------------------------------------------------------------------
// A filter graph that reads a stream its source does not have (a video recorded without
// sound asked for `[0:a]`). ffmpeg names the cause on one line that embeds the WHOLE graph,
// then prints a generic consequence. The dialog showed only the consequence:
//   "Error binding filtergraph inputs/outputs: Invalid argument"
// ---------------------------------------------------------------------------

const GRAPH = '[0:v]trim=start=0:end=2,setpts=PTS-STARTPTS[v0];[0:a]atrim=start=0:end=2,asetpts=PTS-STARTPTS[a0];[a0]aresample=async=1:first_pts=0[aout]';
const NO_AUDIO_STDERR = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'C:\clips\silent.mp4':
  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1920x1080, 60 fps
[fc#0 @ 0000019cfa333040] Stream specifier ':a' in filtergraph description ${GRAPH} matches no streams.
Error binding filtergraph inputs/outputs: Invalid argument`;

test('summarizeFfmpegError names a missing audio stream in words, before the generic line', () => {
  const lines = summarizeFfmpegError(NO_AUDIO_STDERR).split('\n');
  assert.match(lines[0], /ses akışı yok/);
  assert.match(lines[0], /':a'/, 'keeps the ffmpeg specifier for a bug report');
  assert.match(lines[1], /Error binding filtergraph/);
});

test('summarizeFfmpegError drops the embedded filter graph from that line', () => {
  const s = summarizeFfmpegError(NO_AUDIO_STDERR);
  assert.doesNotMatch(s, /atrim|aresample|filtergraph description/);
});

test('summarizeFfmpegError names a missing video stream too', () => {
  const s = summarizeFfmpegError(NO_AUDIO_STDERR.replace("':a'", "':v'"));
  assert.match(s.split('\n')[0], /görüntü akışı yok/);
});

test('summarizeFfmpegError still explains the line when the stderr tail cut its head off', () => {
  // runFfmpeg keeps the last 4000 characters; a real project's graph is longer than that,
  // so only the end of the cause line survives.
  const cut = NO_AUDIO_STDERR.slice(NO_AUDIO_STDERR.indexOf('[a0]aresample'));
  const lines = summarizeFfmpegError(cut).split('\n');
  assert.match(lines[0], /akış/);
  assert.doesNotMatch(lines[0], /aresample/);
  assert.match(lines[1], /Error binding filtergraph/);
});
