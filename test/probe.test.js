import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProbe, parseStreams } from '../ffmpeg/probe.js';

const JSON_OUT = JSON.stringify({
  streams: [
    { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, r_frame_rate: '30000/1001' }
  ],
  format: { duration: '12.345' }
});

test('parseProbe extracts codec/size/fps/duration', () => {
  const r = parseProbe(JSON_OUT);
  assert.equal(r.type, 'video');
  assert.equal(r.codec, 'h264');
  assert.equal(r.width, 1920);
  assert.equal(r.height, 1080);
  assert.ok(Math.abs(r.fps - 29.97) < 0.01);
  assert.ok(Math.abs(r.durationSec - 12.345) < 0.001);
});

test('parseProbe audio-only JSON returns type:audio and does not throw', () => {
  const audioJson = JSON.stringify({
    streams: [{ codec_type: 'audio', codec_name: 'aac' }],
    format: { duration: '5.0' }
  });
  const r = parseProbe(audioJson);
  assert.equal(r.type, 'audio');
  assert.equal(r.codec, 'aac');
  assert.equal(r.width, 0);
  assert.equal(r.height, 0);
  assert.equal(r.fps, 0);
  assert.ok(Math.abs(r.durationSec - 5.0) < 0.001);
  assert.equal(r.hasAudio, true);
});

// width/height are what the picture actually IS on screen — every aspect calculation
// (preview letterboxing, the crop overlay, the export canvas) depends on them. Two
// stream properties make the coded dimensions lie, and both were measured on real files:
//   * SAR: `testsrc 720x480 -vf setsar=32/27` probes as 720x480 / SAR 32:27 / DAR 16:9.
//     The browser and ffmpeg both draw it 16:9; 720/480 is 3:2.
//   * Display Matrix rotation: `-display_rotation 90` probes as 1920x1080 with
//     side_data_list[].rotation = 90, and ffmpeg's autorotate hands the filter graph
//     1080x1920 frames (verified: `-filter_complex "[0:v]null"` → 1080x1920).

test('parseProbe: anamorphic SAR → width/height are the displayed size', () => {
  const json = JSON.stringify({
    streams: [{
      codec_type: 'video', codec_name: 'h264', width: 720, height: 480,
      sample_aspect_ratio: '32:27', display_aspect_ratio: '16:9', r_frame_rate: '30/1',
    }],
    format: { duration: '1.0' },
  });
  const r = parseProbe(json);
  assert.equal(r.width, 853);          // 720 * 32/27 = 853.33 → 853 (DAR 16:9 of a 480 line)
  assert.equal(r.height, 480);
  assert.equal(r.codedWidth, 720);     // the muxer-level size is still available
  assert.equal(r.codedHeight, 480);
});

test('parseProbe: 90° display matrix → width/height are swapped', () => {
  const json = JSON.stringify({
    streams: [{
      codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080,
      sample_aspect_ratio: '1:1', r_frame_rate: '30/1',
      side_data_list: [{ side_data_type: 'Display Matrix', rotation: 90 }],
    }],
    format: { duration: '1.0' },
  });
  const r = parseProbe(json);
  assert.equal(r.width, 1080);
  assert.equal(r.height, 1920);
  assert.equal(r.codedWidth, 1920);
  assert.equal(r.codedHeight, 1080);
});

test('parseProbe: 180° rotation does not swap', () => {
  const json = JSON.stringify({
    streams: [{
      codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080,
      r_frame_rate: '30/1', side_data_list: [{ side_data_type: 'Display Matrix', rotation: 180 }],
    }],
    format: { duration: '1.0' },
  });
  const r = parseProbe(json);
  assert.equal(r.width, 1920);
  assert.equal(r.height, 1080);
});

test('parseProbe: square pixels / no side data → width/height unchanged', () => {
  const r = parseProbe(JSON_OUT);
  assert.equal(r.width, 1920);
  assert.equal(r.height, 1080);
  assert.equal(r.codedWidth, 1920);
  assert.equal(r.codedHeight, 1080);
});

test('parseProbe: degenerate SAR ("0:1") is ignored', () => {
  const json = JSON.stringify({
    streams: [{ codec_type: 'video', codec_name: 'h264', width: 640, height: 360,
      sample_aspect_ratio: '0:1', r_frame_rate: '30/1' }],
    format: { duration: '1.0' },
  });
  const r = parseProbe(json);
  assert.equal(r.width, 640);
  assert.equal(r.height, 360);
});

test('parseProbe throws when no streams at all', () => {
  const bad = JSON.stringify({ streams: [], format: {} });
  assert.throws(() => parseProbe(bad));
});

test('parseStreams reads per-stream durations, so a short audio track is visible', () => {
  // The mp4 format duration is the longer stream; the segmented export check needs each.
  const json = JSON.stringify({
    format: { duration: '22.033333' },
    streams: [
      { codec_type: 'video', codec_name: 'h264', profile: 'Main', level: 41, width: 1920, height: 1080, pix_fmt: 'yuv420p', r_frame_rate: '60/1', extradata_hash: 'CRC32:1', duration: '22.033333' },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '44100', channels: 2, extradata_hash: 'CRC32:2', duration: '17.680000' },
    ],
  });
  const s = parseStreams(json);
  assert.deepEqual(s.video, { codec: 'h264', profile: 'Main', level: 41, width: 1920, height: 1080, pixFmt: 'yuv420p', frameRate: '60/1', extradataHash: 'CRC32:1', durationSec: 22.033333 });
  assert.deepEqual(s.audio, { codec: 'aac', sampleRate: 44100, channels: 2, extradataHash: 'CRC32:2', durationSec: 17.68 });
});

test('parseStreams falls back to the format duration and reports a missing stream as null', () => {
  const s = parseStreams(JSON.stringify({ format: { duration: '5.0' }, streams: [{ codec_type: 'audio', codec_name: 'pcm_s16le', sample_rate: '48000', channels: 2 }] }));
  assert.equal(s.video, null);
  assert.equal(s.audio.durationSec, 5);
});

// An mp3 downloaded from a converter site usually carries its thumbnail as cover art.
// ffprobe lists that picture as a video stream flagged attached_pic (measured on a real
// file: mjpeg 300x300, r_frame_rate 90000/1, avg_frame_rate 0/0). parseProbe took it for
// footage: the sound landed in the Media tab as a 300x300 "video", the Audio tab said
// "Ses dosyası yok.", and on the timeline it became a black video clip.
const COVER_ART_MP3 = JSON.stringify({
  streams: [
    { codec_type: 'audio', codec_name: 'mp3', sample_rate: '44100', channels: 2, disposition: { attached_pic: 0 } },
    { codec_type: 'video', codec_name: 'mjpeg', width: 300, height: 300, r_frame_rate: '90000/1', avg_frame_rate: '0/0', disposition: { attached_pic: 1 } },
  ],
  format: { duration: '3.0' },
});

test('parseProbe: an mp3 with cover art is audio, not a 300x300 video', () => {
  const r = parseProbe(COVER_ART_MP3);
  assert.equal(r.type, 'audio');
  assert.equal(r.codec, 'mp3');
  assert.equal(r.width, 0);
  assert.equal(r.fps, 0);
  assert.equal(r.sampleRate, 44100);
  assert.ok(Math.abs(r.durationSec - 3) < 0.001);
});

test('parseProbe: a video whose cover art comes first still reads the real picture', () => {
  // mkv/mp4 can carry a cover image too, and it may be listed before the footage.
  const json = JSON.stringify({
    streams: [
      { codec_type: 'video', codec_name: 'mjpeg', width: 600, height: 600, r_frame_rate: '90000/1', disposition: { attached_pic: 1 } },
      { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, r_frame_rate: '60/1', avg_frame_rate: '60/1', disposition: { attached_pic: 0 } },
      { codec_type: 'audio', codec_name: 'aac' },
    ],
    format: { duration: '10.0' },
  });
  const r = parseProbe(json);
  assert.equal(r.type, 'video');
  assert.equal(r.codec, 'h264');
  assert.equal(r.width, 1920);
  assert.equal(r.fps, 60);
  assert.equal(r.hasAudio, true);
});

test('parseProbe: cover art alone (no sound, no footage) is still refused', () => {
  const json = JSON.stringify({
    streams: [{ codec_type: 'video', codec_name: 'mjpeg', width: 300, height: 300, disposition: { attached_pic: 1 } }],
    format: { duration: '0' },
  });
  assert.throws(() => parseProbe(json));
});
