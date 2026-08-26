import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEncoders, pickVideoEncoder } from '../ffmpeg/encoder-detect.js';

const SAMPLE = `Encoders:
 V..... libx264              libx264 H.264
 V..... h264_amf             AMD AMF H.264
 V..... h264_nvenc           NVIDIA NVENC H.264
 A..... aac                  AAC`;

test('parseEncoders extracts encoder names', () => {
  const set = parseEncoders(SAMPLE);
  assert.ok(set.has('libx264'));
  assert.ok(set.has('h264_nvenc'));
  assert.ok(set.has('h264_amf'));
  assert.ok(set.has('aac'));
});

test('pickVideoEncoder prefers nvenc over amf over qsv over libx264', () => {
  assert.equal(pickVideoEncoder(new Set(['libx264','h264_amf','h264_nvenc'])), 'h264_nvenc');
  assert.equal(pickVideoEncoder(new Set(['libx264','h264_amf'])), 'h264_amf');
  assert.equal(pickVideoEncoder(new Set(['libx264','h264_qsv'])), 'h264_qsv');
  assert.equal(pickVideoEncoder(new Set(['libx264'])), 'libx264');
});

test('pickVideoEncoder falls back to libx264 when no hw', () => {
  assert.equal(pickVideoEncoder(new Set(['aac'])), 'libx264');
});
