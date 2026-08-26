// Real ffmpeg integration test: proves the speed-ramp export RUNTIME is correct
// (the setpts /TB time-map math), end to end, with NO UI. We actually run ffmpeg on a
// speed-keyframed clip and assert the exported file's DURATION matches buildSpeedTimemap's
// outDur. This is the verification the string-only unit tests cannot give.
//
// What this proves: the export time-remap produces a file whose duration equals the
// emergent (eased) output duration — i.e. the speed keyframes actually take effect and
// the setpts expression (with its commas quoted + /TB conversion) runs correctly under
// real ffmpeg. What it does NOT prove: per-pixel agreement with the live preview.
//
// Portability: skips gracefully (test.skip) when the bundled ffmpeg/ffprobe aren't on
// disk, so the pure unit suite stays green on machines without the binaries. Forces
// SOFTWARE decode (noHwaccel) + libx264 encode so the result isn't GPU-flaky.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildArgs } from '../ffmpeg/command-builder.js';
import { _internal } from '../ffmpeg/command-builder.js';
import { buildSpeedTimemap } from '../src/model/easing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Dev layout: <repo>/resources/ffmpeg/{ffmpeg,ffprobe}.exe (see ffmpeg/paths.js).
const FF_DIR = path.resolve(__dirname, '..', 'resources', 'ffmpeg');
const FFMPEG = path.join(FF_DIR, 'ffmpeg.exe');
const FFPROBE = path.join(FF_DIR, 'ffprobe.exe');
const HAVE_BINS = existsSync(FFMPEG) && existsSync(FFPROBE);

// Mirror ffmpeg/runner.js: turn a buildArgs result into a concrete argv, materializing
// a concat-list temp file (copy mode) and text-clip temp files if present. Our request
// is a re-encode with no text, so neither fires — but we mirror it for faithfulness.
function materializeArgs(build, tmp) {
  let args = build.args;
  if (build.mode === 'copy' && build.concatListContent) {
    const listPath = path.join(tmp, 'list.txt');
    writeFileSync(listPath, build.concatListContent, 'utf8');
    args = args.map((a) => (a === _internal.CONCAT_PLACEHOLDER ? listPath : a));
  }
  if (build.textFiles && build.textFiles.length) {
    const subs = build.textFiles.map((tf, i) => {
      const p = path.join(tmp, `t${i}.txt`);
      writeFileSync(p, tf.content, 'utf8');
      return { token: tf.token, esc: p.replace(/\\/g, '/').replace(/:/g, '\\:') };
    });
    args = args.map((a) => {
      if (typeof a !== 'string') return a;
      let s = a;
      for (const { token, esc } of subs) s = s.split(token).join(esc);
      return s;
    });
  }
  return args;
}

test('speed-ramp export: ffmpeg output duration matches buildSpeedTimemap outDur', { skip: HAVE_BINS ? false : 'bundled ffmpeg/ffprobe not found at resources/ffmpeg — skipping real export test' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-ramp-it-'));
  const inMp4 = path.join(dir, 'in.mp4');
  const outMp4 = path.join(dir, 'out.mp4');
  try {
    // 1. Synthetic 2s 120fps input WITH an audio stream (so the ramp-audio-mute path is
    //    exercised — the output must end up with no audio for a speed-keyframed clip).
    const gen = spawnSync(FFMPEG, [
      '-y',
      '-f', 'lavfi', '-i', 'testsrc2=duration=2:size=320x240:rate=120',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', '-shortest',
      inMp4,
    ], { encoding: 'utf8' });
    assert.equal(gen.status, 0, `lavfi input generation failed:\n${(gen.stderr || '').slice(-800)}`);

    // 2. One speed-keyframed clip over that input. easeInOut dip to 0.25x in the middle.
    const speedKfs = [
      { t: 0, v: 1 },
      { t: 1, v: 0.25, ease: 'easeInOut' },
      { t: 2, v: 1, ease: 'easeInOut' },
    ];
    const clip = {
      sourcePath: inMp4, type: 'video', inSec: 0, outSec: 2, startSec: 0,
      speed: 1, volume: 1, muted: false, transform: null,
      width: 320, height: 240, codec: 'h264', fps: 120, trackIndex: 0,
      keyframes: { speed: speedKfs },
    };
    // noHwaccel → software decode; encoder 'libx264' → software encode. Portable, no GPU.
    const request = {
      clips: [clip],
      output: { width: 320, height: 240 },
      target: { kind: 'mp4', height: null, fps: 0, audioFormat: null },
      outPath: outMp4,
      noHwaccel: true,
    };

    const expected = buildSpeedTimemap(speedKfs, 2).outDur; // > 2s: middle is slowed

    // 3. Build + run the real export.
    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'speed keyframes must force re-encode');
    const args = materializeArgs(build, dir);
    const run = spawnSync(FFMPEG, args, { encoding: 'utf8' });
    assert.equal(run.status, 0, `ffmpeg export failed:\n${(run.stderr || '').slice(-1500)}`);

    // 4. ffprobe the OUTPUT duration.
    const probe = spawnSync(FFPROBE, [
      '-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=nw=1:nk=1', outMp4,
    ], { encoding: 'utf8' });
    assert.equal(probe.status, 0, `ffprobe failed:\n${(probe.stderr || '').slice(-800)}`);
    const measured = parseFloat((probe.stdout || '').trim());
    assert.ok(Number.isFinite(measured), `ffprobe returned no duration: "${probe.stdout}"`);

    // (a) The time-map is honored → setpts /TB runtime math is correct.
    assert.ok(
      Math.abs(measured - expected) < 0.12,
      `output duration ${measured}s should match time-map outDur ${expected}s (diff ${Math.abs(measured - expected).toFixed(4)}s)`,
    );
    // (b) Sanity: the ramp actually slowed the clip vs the 2s source (keyframes took effect).
    assert.ok(
      measured > 2.15,
      `output duration ${measured}s should exceed the 2s source (proves the slow-mo ramp applied)`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Helper: generate a synthetic <dur>s 120fps clip (video+audio) at <p>.
function genClip(p, dur) {
  return spawnSync(FFMPEG, [
    '-y',
    '-f', 'lavfi', '-i', `testsrc2=duration=${dur}:size=320x240:rate=120`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${dur}`,
    '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', '-shortest',
    p,
  ], { encoding: 'utf8' });
}

// Untested edge: a speed-RAMPED clip INSIDE an xfade transition run. This goes through a
// DIFFERENT code path than the single-clip test — buildClipVideoChain's ramp setpts is
// followed by the run's xfade offset math (which uses effDur, now ramp-aware). The primary
// goal is to catch a filtergraph parse / timing failure when ramp + xfade combine.
test('ramped clip inside an xfade run: ffmpeg builds a valid graph + sane duration', { skip: HAVE_BINS ? false : 'bundled ffmpeg/ffprobe not found at resources/ffmpeg — skipping real export test' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-ramp-xf-it-'));
  const aMp4 = path.join(dir, 'a.mp4');
  const bMp4 = path.join(dir, 'b.mp4');
  const outMp4 = path.join(dir, 'out.mp4');
  try {
    // Two 1.5s clips.
    const genA = genClip(aMp4, 1.5);
    assert.equal(genA.status, 0, `clip A generation failed:\n${(genA.stderr || '').slice(-800)}`);
    const genB = genClip(bMp4, 1.5);
    assert.equal(genB.status, 0, `clip B generation failed:\n${(genB.stderr || '').slice(-800)}`);

    const D = 0.3; // xfade duration
    const speedKfs = [
      { t: 0, v: 1 },
      { t: 0.5, v: 0.25, ease: 'easeInOut' },
      { t: 1.5, v: 1, ease: 'easeInOut' },
    ];
    const bSrcDur = 1.5;
    const bOut = buildSpeedTimemap(speedKfs, bSrcDur).outDur; // B's ramped output duration
    const aOut = 1.5;

    // A: normal. B: ramped + transitionIn=fade, startSec contiguous with A's end so they
    // form an xfade RUN. effDur(A)=1.5 → B.startSec=1.5 (within the 0.02s run tolerance).
    const clipA = {
      id: 'a', sourcePath: aMp4, type: 'video', inSec: 0, outSec: 1.5, startSec: 0,
      speed: 1, volume: 1, muted: false, transform: null,
      width: 320, height: 240, codec: 'h264', fps: 120, trackIndex: 0, keyframes: {},
    };
    const clipB = {
      id: 'b', sourcePath: bMp4, type: 'video', inSec: 0, outSec: 1.5, startSec: 1.5,
      speed: 1, volume: 1, muted: false, transform: null,
      width: 320, height: 240, codec: 'h264', fps: 120, trackIndex: 0,
      keyframes: { speed: speedKfs },
      transitionIn: { type: 'fade', durationSec: D },
    };
    const request = {
      clips: [clipA, clipB],
      output: { width: 320, height: 240 },
      target: { kind: 'mp4', height: null, fps: 0, audioFormat: null },
      outPath: outMp4,
      noHwaccel: true,
    };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'transition + ramp must force re-encode');
    const args = materializeArgs(build, dir);
    const run = spawnSync(FFMPEG, args, { encoding: 'utf8' });

    // PRIMARY assertion: the ramp+xfade filtergraph is VALID and ffmpeg succeeds. If this
    // fails, surface the ffmpeg error + the filtergraph so the ramp/transition interaction
    // can be looked at (do NOT paper over it).
    const fcIdx = args.indexOf('-filter_complex');
    const fc = fcIdx >= 0 ? args[fcIdx + 1] : '(no -filter_complex)';
    assert.equal(
      run.status, 0,
      `ffmpeg failed on ramp-inside-xfade run.\n--- stderr ---\n${(run.stderr || '').slice(-1800)}\n--- filter_complex ---\n${fc}`,
    );
    assert.ok(existsSync(outMp4), 'output file should exist');

    const probe = spawnSync(FFPROBE, [
      '-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=nw=1:nk=1', outMp4,
    ], { encoding: 'utf8' });
    assert.equal(probe.status, 0, `ffprobe failed:\n${(probe.stderr || '').slice(-800)}`);
    const measured = parseFloat((probe.stdout || '').trim());
    assert.ok(Number.isFinite(measured), `ffprobe returned no duration: "${probe.stdout}"`);

    // Sane duration: run output ≈ aOut + bOut − D (xfade compacts by the transition dur).
    const expected = aOut + bOut - D;
    assert.ok(
      Math.abs(measured - expected) < 0.2,
      `run duration ${measured}s should be ≈ aOut+bOut−D = ${expected.toFixed(3)}s (diff ${Math.abs(measured - expected).toFixed(4)}s)`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The "video ends on a black frame" bug: a clip stream can end a sub-frame before its overlay
// enable window, and with overlay eof_action=pass the black base showed through on the final
// frame. eof_action=repeat must hold the clip's last (non-black) frame instead. We export a
// colorful clip via the overlay path (fitMode 'fit' → not the single fast-path) and assert the
// LAST tenths of a second contain NO black frame.
test('export does not end on a black frame (overlay eof_action=repeat)', { skip: HAVE_BINS ? false : 'bundled ffmpeg/ffprobe not found at resources/ffmpeg — skipping real export test' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-blackframe-it-'));
  const inMp4 = path.join(dir, 'in.mp4');
  const outMp4 = path.join(dir, 'out.mp4');
  try {
    // 2s colorful 60fps source (testsrc2 is never black) + an audio stream.
    const gen = spawnSync(FFMPEG, [
      '-y',
      '-f', 'lavfi', '-i', 'testsrc2=duration=2:size=320x240:rate=60',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
      '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', inMp4,
    ], { encoding: 'utf8' });
    assert.equal(gen.status, 0, `input generation failed:\n${(gen.stderr || '').slice(-800)}`);

    const clip = {
      id: 'v', sourcePath: inMp4, type: 'video', inSec: 0, outSec: 2, startSec: 0,
      speed: 1, volume: 1, muted: false, transform: null, fitMode: 'fit',   // 'fit' → overlay path
      width: 320, height: 240, codec: 'h264', fps: 60, trackIndex: 0, keyframes: {},
    };
    const request = {
      clips: [clip], output: { width: 320, height: 240 },
      target: { kind: 'mp4', height: 240, fps: 0, audioFormat: null },     // height set → re-encode
      outPath: outMp4, noHwaccel: true,
    };
    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode');
    const fc = build.args[build.args.indexOf('-filter_complex') + 1];
    assert.match(fc, /eof_action=repeat/);                  // the fix is in the graph
    const run = spawnSync(FFMPEG, materializeArgs(build, dir), { encoding: 'utf8' });
    assert.equal(run.status, 0, `export failed:\n${(run.stderr || '').slice(-1500)}`);

    // Inspect the last ~0.25s: print per-frame average luma. A black tail frame ≈ 16 (limited
    // range); testsrc2 frames are far brighter, so the MIN over the tail must clear black.
    const probe = spawnSync(FFMPEG, [
      '-sseof', '-0.25', '-i', outMp4, '-vf', 'signalstats,metadata=print:file=-', '-f', 'null', '-',
    ], { encoding: 'utf8' });
    const yavgs = [...(probe.stdout + probe.stderr).matchAll(/YAVG=([\d.]+)/g)].map((m) => parseFloat(m[1]));
    assert.ok(yavgs.length > 0, `no YAVG samples parsed:\n${(probe.stderr || '').slice(-600)}`);
    const minY = Math.min(...yavgs);
    assert.ok(minY > 24, `tail frames must not be black; min YAVG=${minY} over ${yavgs.length} frames`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
