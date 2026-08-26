import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveFfmpegPath, resolveFfprobePath } from '../ffmpeg/paths.js';

test('dev mode resolves into project resources dir', () => {
  const p = resolveFfmpegPath({ isPackaged: false, appDir: 'C:\\proj', resourcesPath: 'X' });
  assert.equal(p, 'C:\\proj\\resources\\ffmpeg\\ffmpeg.exe');
});

test('packaged mode resolves into asar.unpacked resources', () => {
  const p = resolveFfmpegPath({ isPackaged: true, appDir: 'ignored', resourcesPath: 'C:\\app\\resources' });
  assert.equal(p, 'C:\\app\\resources\\app.asar.unpacked\\resources\\ffmpeg\\ffmpeg.exe');
});

test('ffprobe path mirrors ffmpeg path', () => {
  const p = resolveFfprobePath({ isPackaged: false, appDir: 'C:\\proj', resourcesPath: 'X' });
  assert.equal(p, 'C:\\proj\\resources\\ffmpeg\\ffprobe.exe');
});
