import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveFfmpegPath, resolveFfprobePath } from '../ffmpeg/paths.js';

// Expectations are built with path.join, like the implementation: the contract is
// WHICH directories get joined, not which separator the host OS uses. (The app is
// Windows-only, but the suite also runs on Linux in CI.)

test('dev mode resolves into project resources dir', () => {
  const p = resolveFfmpegPath({ isPackaged: false, appDir: 'C:\\proj', resourcesPath: 'X' });
  assert.equal(p, path.join('C:\\proj', 'resources', 'ffmpeg', 'ffmpeg.exe'));
});

test('packaged mode resolves into asar.unpacked resources', () => {
  const p = resolveFfmpegPath({ isPackaged: true, appDir: 'ignored', resourcesPath: 'C:\\app\\resources' });
  assert.equal(p, path.join('C:\\app\\resources', 'app.asar.unpacked', 'resources', 'ffmpeg', 'ffmpeg.exe'));
});

test('ffprobe path mirrors ffmpeg path', () => {
  const p = resolveFfprobePath({ isPackaged: false, appDir: 'C:\\proj', resourcesPath: 'X' });
  assert.equal(p, path.join('C:\\proj', 'resources', 'ffmpeg', 'ffprobe.exe'));
});
