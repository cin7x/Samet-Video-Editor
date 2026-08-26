import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildArgs } from '../ffmpeg/command-builder.js';
import { runFfmpeg } from '../ffmpeg/runner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FFMPEG = path.join(__dirname, '..', 'resources', 'ffmpeg', 'ffmpeg.exe');
const have = existsSync(FFMPEG);

test('copy-mode merge runs via runFfmpeg and produces output', { skip: !have ? 'no ffmpeg' : false }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-copy-'));
  const mk = (name) => {
    const p = path.join(dir, name);
    execFileSync(FFMPEG, ['-y','-f','lavfi','-i','testsrc=duration=2:size=320x240:rate=30',
      '-f','lavfi','-i','sine=frequency=440:duration=2','-shortest',
      '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac', p]);
    return p;
  };
  const a = mk('a.mp4'), b = mk('b.mp4');
  const out = path.join(dir, 'merged.mp4');
  // v2 request shape: clips with startSec, type, trackIndex, transform; output canvas
  const request = {
    clips: [
      { sourcePath: a, type: 'video', inSec: 0, outSec: 2, startSec: 0, durationSec: 2,
        volume: 1, speed: 1, muted: false, transform: null, fps: 30, hasAudio: true,
        width: 320, height: 240, codec: 'h264', trackIndex: 0 },
      { sourcePath: b, type: 'video', inSec: 0, outSec: 2, startSec: 2, durationSec: 2,
        volume: 1, speed: 1, muted: false, transform: null, fps: 30, hasAudio: true,
        width: 320, height: 240, codec: 'h264', trackIndex: 0 },
    ],
    output: { width: 320, height: 240 },
    target: { kind: 'mp4', height: null, audioFormat: null },
    outPath: out,
  };
  const build = buildArgs(request, 'libx264');
  assert.equal(build.mode, 'copy');   // no re-encode for plain merge
  let maxPct = 0;
  const r = await runFfmpeg(FFMPEG, build, 4, (p) => { maxPct = Math.max(maxPct, p); });
  assert.equal(r.ok, true, 'runner failed: ' + (r.error || ''));
  assert.ok(existsSync(out) && statSync(out).size > 0, 'no merged output');
  rmSync(dir, { recursive: true, force: true });
});
