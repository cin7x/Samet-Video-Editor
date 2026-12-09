/**
 * export-integration.test.js — Phase 5 v2 integration tests.
 * Runs real ffmpeg for each export case. Skipped if binary absent.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildArgs, _internal } from '../ffmpeg/command-builder.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FFMPEG = path.join(__dirname, '..', 'resources', 'ffmpeg', 'ffmpeg.exe');
const haveFfmpeg = existsSync(FFMPEG);
const SKIP = haveFfmpeg ? false : 'ffmpeg binary not present';

const W = 320;
const H = 240;

/**
 * Run ffmpeg with build.args, substituting CONCAT_PLACEHOLDER with a real temp list file.
 * Returns spawnSync result.
 */
function runBuild(build, outPath) {
  let args = build.args;
  let tmpList = null;

  if (build.mode === 'copy' && build.concatListContent) {
    const listFile = outPath + '.list.txt';
    writeFileSync(listFile, build.concatListContent, 'utf8');
    tmpList = listFile;
    args = args.map((a) => (a === _internal.CONCAT_PLACEHOLDER ? listFile : a));
  }

  const r = spawnSync(FFMPEG, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  return { r, tmpList };
}

function assertSuccess(r, outPath, label) {
  assert.equal(
    r.status, 0,
    `${label}: ffmpeg exited ${r.status}\n--- stderr (last 1000) ---\n${(r.stderr || '').slice(-1000)}`
  );
  assert.ok(
    existsSync(outPath) && statSync(outPath).size > 0,
    `${label}: output file missing or empty`
  );
}

/**
 * Create a test video (testsrc + sine) in a temp dir.
 */
function makeVideo(dir, name, { dur = 3, fps = 30 } = {}) {
  const p = path.join(dir, name);
  execFileSync(FFMPEG, [
    '-y',
    '-f', 'lavfi', '-i', `testsrc=duration=${dur}:size=${W}x${H}:rate=${fps}`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${dur}`,
    '-shortest',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    p,
  ]);
  return p;
}

/**
 * Create a solid-color PNG image.
 */
function makeImage(dir, name) {
  const p = path.join(dir, name);
  execFileSync(FFMPEG, [
    '-y',
    '-f', 'lavfi', '-i', `color=c=blue:s=${W}x${H}:r=1`,
    '-vframes', '1',
    p,
  ]);
  return p;
}

function makeClip(over = {}) {
  const c = {
    type: 'video',
    inSec: 0,
    outSec: 3,
    startSec: 0,
    speed: 1,
    volume: 1,
    muted: false,
    transform: null,
    width: W,
    height: H,
    fps: 30,
    codec: 'h264',
    hasAudio: true,
    trackIndex: 0,
    ...over,
  };
  // Source duration — needsReencode needs it to tell an untrimmed clip (copy-safe)
  // from a tail trim (outpoint is not frame-exact). Default: the clip is untrimmed.
  if (c.durationSec == null) c.durationSec = c.outSec;
  return c;
}

function makeRequest(clips, targetOver = {}) {
  return {
    clips,
    output: { width: W, height: H },
    target: { kind: 'mp4', height: null, audioFormat: null, ...targetOver },
    outPath: null, // set per test
  };
}

/** Duration of a rendered file, in seconds. */
function probeDur(file) {
  const out = execFileSync(
    path.join(__dirname, '..', 'resources', 'ffmpeg', 'ffprobe.exe'),
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
    { encoding: 'utf8' });
  return parseFloat(out.trim());
}

// ============================================================
// Regression: "Orijinal (kopya)" export honours the trim exactly.
//
// The concat demuxer's inpoint rewinds to the preceding keyframe, so a 15s source cut
// to [3,13] used to export as 13.09s with the trimmed-away first 3 seconds visible.
// A cut that is not keyframe-aligned must now take the encode path instead.
// ============================================================
test('trimmed "Orijinal" export keeps the exact trimmed duration', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-trim-'));
  try {
    // GOP of 4s (120 frames @30fps) — keyframes land at 0/4/8/12, so a cut at 3 is not aligned.
    const src = path.join(dir, 'src.mp4');
    execFileSync(FFMPEG, [
      '-y', '-loglevel', 'error',
      '-f', 'lavfi', '-i', `testsrc=duration=15:size=${W}x${H}:rate=30`,
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=15',
      '-shortest', '-c:v', 'libx264', '-g', '120', '-bf', '3',
      '-pix_fmt', 'yuv420p', '-c:a', 'aac', src,
    ]);
    const out = path.join(dir, 'out.mp4');

    // User's report: 15s source, 3s off the head and 2s off the tail → expect 10s.
    const clips = [makeClip({ sourcePath: src, inSec: 3, outSec: 13, durationSec: 15, startSec: 0 })];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'a keyframe-misaligned cut must not stream-copy');

    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'trimmed export');
    const dur = probeDur(out);
    assert.ok(Math.abs(dur - 10) < 0.15, `expected ~10s, got ${dur}s`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 1: single-track gapless 2-clip → COPY mode
// ============================================================
test('case 1: single-track gapless 2-clip copy merge', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it1-'));
  try {
    const a = makeVideo(dir, 'a.mp4', { dur: 2 });
    const b = makeVideo(dir, 'b.mp4', { dur: 2 });
    const out = path.join(dir, 'out.mp4');

    const clips = [
      makeClip({ sourcePath: a, inSec: 0, outSec: 2, startSec: 0 }),
      makeClip({ sourcePath: b, inSec: 0, outSec: 2, startSec: 2 }),
    ];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'copy', 'case 1 must use copy mode');
    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 1 copy merge');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 2: single-track speed=2 → encode
// ============================================================
test('case 2: single-track speed=2 encode', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it2-'));
  try {
    const a = makeVideo(dir, 'a.mp4', { dur: 3 });
    const out = path.join(dir, 'out.mp4');

    const clips = [makeClip({ sourcePath: a, speed: 2, inSec: 0, outSec: 3, startSec: 0 })];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 2 must use encode mode');
    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 2 speed encode');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 3: two-track overlay, top clip full-frame (no transform)
// ============================================================
test('case 3: two-track overlay, top clip full-frame', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it3-'));
  try {
    const base = makeVideo(dir, 'base.mp4', { dur: 4 });
    const top = makeVideo(dir, 'top.mp4', { dur: 2 });
    const out = path.join(dir, 'out.mp4');

    const clips = [
      makeClip({ sourcePath: base, trackIndex: 0, startSec: 0, inSec: 0, outSec: 4 }),
      makeClip({ sourcePath: top, trackIndex: 1, startSec: 1, inSec: 0, outSec: 2 }),
    ];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 3 must use encode mode');
    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 3 two-track overlay');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 4: two-track WITH transform {x:0.5,y:0.1,scale:0.4}
// ============================================================
test('case 4: two-track overlay with transform', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it4-'));
  try {
    const base = makeVideo(dir, 'base.mp4', { dur: 4 });
    const top = makeVideo(dir, 'top.mp4', { dur: 4 });
    const out = path.join(dir, 'out.mp4');

    const clips = [
      makeClip({ sourcePath: base, trackIndex: 0, startSec: 0, inSec: 0, outSec: 4 }),
      makeClip({
        sourcePath: top,
        trackIndex: 1,
        startSec: 0,
        inSec: 0,
        outSec: 4,
        transform: { x: 0.5, y: 0.1, scale: 0.4 },
      }),
    ];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 4 must use encode mode');
    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 4 transform overlay');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 5: image overlay on base video
// ============================================================
test('case 5: image overlay on base video', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it5-'));
  try {
    const base = makeVideo(dir, 'base.mp4', { dur: 4 });
    const img = makeImage(dir, 'img.png');
    const out = path.join(dir, 'out.mp4');

    const clips = [
      makeClip({ sourcePath: base, trackIndex: 0, type: 'video', startSec: 0, inSec: 0, outSec: 4 }),
      makeClip({
        sourcePath: img,
        trackIndex: 1,
        type: 'image',
        startSec: 1,
        inSec: 0,
        outSec: 2,
        transform: { x: 0.1, y: 0.1, scale: 0.3 },
      }),
    ];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 5 must use encode mode');
    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 5 image overlay');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 6: GIF export
// ============================================================
test('case 6: gif export', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it6-'));
  try {
    const a = makeVideo(dir, 'a.mp4', { dur: 2 });
    const out = path.join(dir, 'out.gif');

    const clips = [makeClip({ sourcePath: a, startSec: 0, inSec: 0, outSec: 2 })];
    const request = {
      ...makeRequest(clips, { kind: 'gif', height: 120, audioFormat: null }),
      outPath: out,
    };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 6 must use encode mode');
    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 6 gif');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 7: audio-only mp3 export
// ============================================================
test('case 7: audio-only mp3 export', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it7-'));
  try {
    const a = makeVideo(dir, 'a.mp4', { dur: 2 });
    const out = path.join(dir, 'out.mp3');

    const clips = [makeClip({ sourcePath: a, startSec: 0, inSec: 0, outSec: 2 })];
    const request = {
      ...makeRequest(clips, { kind: 'audio', height: null, audioFormat: 'mp3' }),
      outPath: out,
    };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 7 must use encode mode');
    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 7 audio mp3');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 8: base video clip + standalone audio clip on track 1
// ============================================================

/**
 * Create a pure audio-only file (sine wave) using lavfi.
 */
function makeAudio(dir, name, { dur = 3 } = {}) {
  const p = path.join(dir, name);
  execFileSync(FFMPEG, [
    '-y',
    '-f', 'lavfi', '-i', `sine=frequency=880:duration=${dur}`,
    '-c:a', 'aac',
    p,
  ]);
  return p;
}

// ============================================================
// Case 9: base video clip WITH crop → encode → exit 0, non-empty mp4
// ============================================================
test('case 9: single video clip with crop={x:0.1,y:0.2,w:0.5,h:0.5} encode → exit 0, non-empty mp4', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it9-'));
  try {
    const a = makeVideo(dir, 'a.mp4', { dur: 3 });
    const out = path.join(dir, 'out.mp4');

    const clips = [
      makeClip({
        sourcePath: a,
        startSec: 0,
        inSec: 0,
        outSec: 3,
        crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.5 },
        fitMode: 'fit',
      }),
    ];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 9 must use encode mode (crop forces re-encode)');

    // Verify the crop filter is present in the filter_complex
    const fcIdx = build.args.indexOf('-filter_complex');
    assert.ok(fcIdx !== -1, 'must have filter_complex');
    const fc = build.args[fcIdx + 1];
    assert.match(fc, /crop=iw\*0\.5:ih\*0\.5:iw\*0\.1:ih\*0\.2/, 'crop filter must be in filter_complex');

    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 9 crop encode');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 10: Two adjacent same-track clips, second has transitionIn:fade
// ============================================================
test('case 10: two adjacent clips with fade transition → valid mp4', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it10-'));
  try {
    const a = makeVideo(dir, 'a.mp4', { dur: 3 });
    const b = makeVideo(dir, 'b.mp4', { dur: 3 });
    const out = path.join(dir, 'out.mp4');

    const clips = [
      makeClip({ sourcePath: a, startSec: 0, inSec: 0, outSec: 3, trackIndex: 0 }),
      makeClip({
        sourcePath: b, startSec: 3, inSec: 0, outSec: 3, trackIndex: 0,
        transitionIn: { type: 'fade', durationSec: 0.5 }
      }),
    ];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 10 must use encode mode');

    const fc = build.args[build.args.indexOf('-filter_complex') + 1];
    assert.match(fc, /xfade=transition=fade/, 'case 10: must contain xfade fade');
    assert.match(fc, /acrossfade=d=/, 'case 10: must contain acrossfade');

    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 10 fade transition');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 11: Two adjacent clips, type=slideleft
// ============================================================
test('case 11: two adjacent clips with slideleft transition → valid mp4', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it11-'));
  try {
    const a = makeVideo(dir, 'a.mp4', { dur: 3 });
    const b = makeVideo(dir, 'b.mp4', { dur: 3 });
    const out = path.join(dir, 'out.mp4');

    const clips = [
      makeClip({ sourcePath: a, startSec: 0, inSec: 0, outSec: 3, trackIndex: 0 }),
      makeClip({
        sourcePath: b, startSec: 3, inSec: 0, outSec: 3, trackIndex: 0,
        transitionIn: { type: 'slideleft', durationSec: 0.5 }
      }),
    ];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    const fc = build.args[build.args.indexOf('-filter_complex') + 1];
    assert.match(fc, /xfade=transition=slideleft/, 'case 11: must contain xfade slideleft');

    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 11 slideleft transition');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 12: Three adjacent clips — clips 2 & 3 have transitionIn (3-clip chain)
// ============================================================
test('case 12: three adjacent clips with transitions (3-clip chain) → valid mp4', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it12-'));
  try {
    const a = makeVideo(dir, 'a.mp4', { dur: 3 });
    const b = makeVideo(dir, 'b.mp4', { dur: 3 });
    const c = makeVideo(dir, 'c.mp4', { dur: 3 });
    const out = path.join(dir, 'out.mp4');

    const clips = [
      makeClip({ sourcePath: a, startSec: 0, inSec: 0, outSec: 3, trackIndex: 0 }),
      makeClip({
        sourcePath: b, startSec: 3, inSec: 0, outSec: 3, trackIndex: 0,
        transitionIn: { type: 'fade', durationSec: 0.5 }
      }),
      makeClip({
        sourcePath: c, startSec: 6, inSec: 0, outSec: 3, trackIndex: 0,
        transitionIn: { type: 'dissolve', durationSec: 0.5 }
      }),
    ];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 12 must use encode mode');

    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 12 three-clip chain');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 13: Transition on track 0 + independent overlay clip on track 1
// ============================================================
test('case 13: transition on track 0 + overlay clip on track 1 → valid mp4', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it13-'));
  try {
    const a = makeVideo(dir, 'a.mp4', { dur: 3 });
    const b = makeVideo(dir, 'b.mp4', { dur: 3 });
    const over = makeVideo(dir, 'over.mp4', { dur: 2 });
    const out = path.join(dir, 'out.mp4');

    const clips = [
      makeClip({ sourcePath: a, startSec: 0, inSec: 0, outSec: 3, trackIndex: 0 }),
      makeClip({
        sourcePath: b, startSec: 3, inSec: 0, outSec: 3, trackIndex: 0,
        transitionIn: { type: 'fade', durationSec: 0.5 }
      }),
      makeClip({
        sourcePath: over, startSec: 1, inSec: 0, outSec: 2, trackIndex: 1,
        transform: { x: 0.5, y: 0.1, scale: 0.4 }
      }),
    ];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 13 must use encode mode');

    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 13 transition + overlay');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('case 8: base video (track 0) + audio clip (track 1) → encode → exit 0, non-empty mp4', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it8-'));
  try {
    const base = makeVideo(dir, 'base.mp4', { dur: 4 });
    const music = makeAudio(dir, 'music.m4a', { dur: 3 });
    const out = path.join(dir, 'out.mp4');

    const clips = [
      makeClip({
        sourcePath: base,
        type: 'video',
        trackIndex: 0,
        startSec: 0,
        inSec: 0,
        outSec: 4,
      }),
      makeClip({
        sourcePath: music,
        type: 'audio',
        trackIndex: 1,
        startSec: 1,
        inSec: 0,
        outSec: 3,
        codec: 'aac',
        width: 0,
        height: 0,
      }),
    ];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 8 must use encode mode');

    // Verify audio clip is NOT in video overlay chain
    const fcIdx = build.args.indexOf('-filter_complex');
    assert.ok(fcIdx !== -1, 'must have filter_complex');
    const fc = build.args[fcIdx + 1];
    assert.ok(!fc.includes('[1:v]'), 'audio clip must not appear in video chain');
    assert.match(fc, /adelay/, 'audio clip must contribute adelay');
    assert.match(fc, /amix/, 'two audio sources must produce amix');

    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 8 video+audio clip');

    // Light stderr check — no fatal audio graph error
    assert.ok(
      !(r.stderr || '').toLowerCase().includes('no such filter'),
      `case 8: unexpected filter error in stderr`
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 14: x keyframes — animated overlay position
// ============================================================
test('case 14: x keyframe animation [{t:0,v:0},{t:2,v:0.5}] → valid mp4', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it14-'));
  try {
    const base = makeVideo(dir, 'base.mp4', { dur: 4 });
    const top = makeVideo(dir, 'top.mp4', { dur: 3 });
    const out = path.join(dir, 'out.mp4');

    const clips = [
      makeClip({ sourcePath: base, trackIndex: 0, startSec: 0, inSec: 0, outSec: 4 }),
      makeClip({
        sourcePath: top,
        trackIndex: 1,
        startSec: 0,
        inSec: 0,
        outSec: 3,
        transform: { x: 0, y: 0, scale: 0.5 },
        keyframes: { x: [{ t: 0, v: 0 }, { t: 2, v: 0.5 }] },
      }),
    ];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 14 must use encode mode');
    const fc = build.args[build.args.indexOf('-filter_complex') + 1];
    assert.match(fc, /overlay=x='/, 'case 14: must have animated x overlay expression');

    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 14 x-keyframe animation');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 15: opacity keyframes — fade-in animation
// ============================================================
test('case 15: opacity keyframes [{t:0,v:0},{t:1,v:1}] (fade in) → valid mp4', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it15-'));
  try {
    const base = makeVideo(dir, 'base.mp4', { dur: 4 });
    const top = makeVideo(dir, 'top.mp4', { dur: 3 });
    const out = path.join(dir, 'out.mp4');

    const clips = [
      makeClip({ sourcePath: base, trackIndex: 0, startSec: 0, inSec: 0, outSec: 4 }),
      makeClip({
        sourcePath: top,
        trackIndex: 1,
        startSec: 0,
        inSec: 0,
        outSec: 3,
        keyframes: { opacity: [{ t: 0, v: 0 }, { t: 1, v: 1 }] },
      }),
    ];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 15 must use encode mode');
    const fc = build.args[build.args.indexOf('-filter_complex') + 1];
    assert.match(fc, /geq=r=/, 'case 15: must have geq filter for opacity');

    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 15 opacity fade-in');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 16: volume keyframes — animated volume
// ============================================================
test('case 16: volume keyframes [{t:0,v:0},{t:2,v:1}] → valid mp4', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it16-'));
  try {
    const a = makeVideo(dir, 'a.mp4', { dur: 3 });
    const out = path.join(dir, 'out.mp4');

    const clips = [
      makeClip({
        sourcePath: a,
        startSec: 0,
        inSec: 0,
        outSec: 3,
        keyframes: { volume: [{ t: 0, v: 0 }, { t: 2, v: 1 }] },
      }),
    ];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 16 must use encode mode');
    const fc = build.args[build.args.indexOf('-filter_complex') + 1];
    assert.match(fc, /volume='/, 'case 16: must have animated volume expression');

    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 16 volume keyframes');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 17: scale keyframes — animated scale
// ============================================================
test('case 17: scale keyframes [{t:0,v:0.3},{t:2,v:0.8}] → valid mp4', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it17-'));
  try {
    const base = makeVideo(dir, 'base.mp4', { dur: 4 });
    const top = makeVideo(dir, 'top.mp4', { dur: 3 });
    const out = path.join(dir, 'out.mp4');

    const clips = [
      makeClip({ sourcePath: base, trackIndex: 0, startSec: 0, inSec: 0, outSec: 4 }),
      makeClip({
        sourcePath: top,
        trackIndex: 1,
        startSec: 0,
        inSec: 0,
        outSec: 3,
        keyframes: { scale: [{ t: 0, v: 0.3 }, { t: 2, v: 0.8 }] },
      }),
    ];
    const request = { ...makeRequest(clips), outPath: out };

    const build = buildArgs(request, 'libx264');
    assert.equal(build.mode, 'encode', 'case 17 must use encode mode');
    const fc = build.args[build.args.indexOf('-filter_complex') + 1];
    assert.match(fc, /scale=w=/, 'case 17: must have animated scale expression');

    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'case 17 scale keyframes');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Case 18: quality:'small' smaller than quality:'high' for same source
// ============================================================
test('case 18: quality:small output is smaller than quality:high for same clip', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-it18-'));
  try {
    const src = makeVideo(dir, 'src.mp4', { dur: 3 });
    const outHigh  = path.join(dir, 'out-high.mp4');
    const outSmall = path.join(dir, 'out-small.mp4');

    const clips = [makeClip({ sourcePath: src, startSec: 0, inSec: 0, outSec: 3 })];
    // Use target.height to force re-encode path (copy mode skips quality control)
    const targetOver = { height: H };

    // Encode with quality:'high'
    const reqHigh  = { ...makeRequest(clips, targetOver), outPath: outHigh,  quality: 'high' };
    const buildHigh = buildArgs(reqHigh, 'libx264');
    assert.equal(buildHigh.mode, 'encode', 'case 18 high must use encode mode');
    const { r: rHigh } = runBuild(buildHigh, outHigh);
    assertSuccess(rHigh, outHigh, 'case 18 high quality encode');

    // Encode with quality:'small'
    const reqSmall  = { ...makeRequest(clips, targetOver), outPath: outSmall, quality: 'small' };
    const buildSmall = buildArgs(reqSmall, 'libx264');
    assert.equal(buildSmall.mode, 'encode', 'case 18 small must use encode mode');

    // Confirm -crf 27 is used for small
    const argsSmall = buildSmall.args;
    const crfIdx = argsSmall.indexOf('-crf');
    assert.ok(crfIdx !== -1, 'case 18: small must contain -crf');
    assert.equal(argsSmall[crfIdx + 1], '27', 'case 18: small crf must be 27');

    const { r: rSmall } = runBuild(buildSmall, outSmall);
    assertSuccess(rSmall, outSmall, 'case 18 small quality encode');

    // Compare sizes: high should be larger than small
    const sizeHigh  = statSync(outHigh).size;
    const sizeSmall = statSync(outSmall).size;
    assert.ok(
      sizeHigh > sizeSmall,
      `case 18: high (${sizeHigh} bytes) should be larger than small (${sizeSmall} bytes)`
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================
// Regression: a source with NO audio stream (a capture recorded with sound off,
// a screen recording, a silent download). The builder used to ask for `[N:a]` from
// it anyway, and ffmpeg refused the whole graph before encoding a single frame:
//   Stream specifier ':a' in filtergraph description ... matches no streams.
//   Error binding filtergraph inputs/outputs: Invalid argument
// The preview plays such a clip silently, so the export must too.
// ============================================================

/** Video-only test source: testsrc, no audio stream at all. */
function makeSilentVideo(dir, name, { dur = 3, fps = 30 } = {}) {
  const p = path.join(dir, name);
  execFileSync(FFMPEG, [
    '-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `testsrc=duration=${dur}:size=${W}x${H}:rate=${fps}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    p,
  ]);
  return p;
}

/** Number of audio streams in a rendered file. */
function audioStreamCount(file) {
  const out = execFileSync(
    path.join(__dirname, '..', 'resources', 'ffmpeg', 'ffprobe.exe'),
    ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file],
    { encoding: 'utf8' });
  return out.trim() ? out.trim().split(/\r?\n/).length : 0;
}

test('silent source alone → mp4 exports with no audio stream', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-silent1-'));
  try {
    const s = makeSilentVideo(dir, 's.mp4', { dur: 3 });
    const out = path.join(dir, 'out.mp4');
    // Tail trim → encode path (the copy path never builds a filter graph).
    const clips = [makeClip({ sourcePath: s, inSec: 0, outSec: 2, durationSec: 3, hasAudio: false })];
    const build = buildArgs({ ...makeRequest(clips), outPath: out }, 'libx264');
    assert.equal(build.mode, 'encode');
    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'silent source alone');
    assert.equal(audioStreamCount(out), 0, 'nothing to mix → no audio stream');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('silent source next to a sound source → mp4 keeps the sound clip\'s audio', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-silent2-'));
  try {
    const s = makeSilentVideo(dir, 's.mp4', { dur: 3 });
    const a = makeVideo(dir, 'a.mp4', { dur: 3 });
    const out = path.join(dir, 'out.mp4');
    const clips = [
      makeClip({ sourcePath: s, startSec: 0, hasAudio: false }),
      makeClip({ sourcePath: a, startSec: 3 }),
    ];
    const build = buildArgs({ ...makeRequest(clips), outPath: out }, 'libx264');
    assert.equal(build.mode, 'encode', 'mixed audio presence forces the encode path');
    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'silent + sound');
    assert.equal(audioStreamCount(out), 1, 'the sound clip still reaches the output');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('silent source inside a transition run → mp4 exports', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-silent3-'));
  try {
    const a = makeVideo(dir, 'a.mp4', { dur: 3 });
    const s = makeSilentVideo(dir, 's.mp4', { dur: 3 });
    const out = path.join(dir, 'out.mp4');
    const clips = [
      makeClip({ sourcePath: a, startSec: 0 }),
      makeClip({ sourcePath: s, startSec: 3, hasAudio: false, transitionIn: { type: 'fade', durationSec: 0.5 } }),
    ];
    const build = buildArgs({ ...makeRequest(clips), outPath: out }, 'libx264');
    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'silent clip in a run');
    assert.equal(audioStreamCount(out), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('silent source → wav export renders silence instead of failing', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-silent4-'));
  try {
    const s = makeSilentVideo(dir, 's.mp4', { dur: 3 });
    const out = path.join(dir, 'out.wav');
    const clips = [makeClip({ sourcePath: s, hasAudio: false })];
    const build = buildArgs({ ...makeRequest(clips, { kind: 'audio', audioFormat: 'wav' }), outPath: out }, 'libx264');
    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'silent source wav');
    assert.ok(Math.abs(probeDur(out) - 3) < 0.1, `expected ~3s of silence, got ${probeDur(out)}s`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The natural workaround once that error shows up — give the silent clip some sound by
// dropping music on another track — failed the same way: the music adds a working `[1:a]`
// but the silent clip's `[0:a]` was still in the graph.
test('silent source + music on another track → mp4 carries the music', { skip: SKIP }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-silent5-'));
  try {
    const s = makeSilentVideo(dir, 's.mp4', { dur: 4 });
    const music = makeAudio(dir, 'music.m4a', { dur: 3 });
    const out = path.join(dir, 'out.mp4');
    const clips = [
      makeClip({ sourcePath: s, trackIndex: 0, outSec: 4, hasAudio: false }),
      makeClip({ sourcePath: music, type: 'audio', trackIndex: 1, startSec: 1, outSec: 3, codec: 'aac', width: 0, height: 0 }),
    ];
    const build = buildArgs({ ...makeRequest(clips), outPath: out }, 'libx264');
    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'silent video + music');
    assert.equal(audioStreamCount(out), 1, 'the music reaches the output');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A downloaded sound effect usually embeds its thumbnail as cover art (a video stream
// flagged attached_pic). Probed as audio now, it reaches the builder as an audio clip;
// the cover stream is never connected, so the export must neither decode nor show it.
test('mp3 with cover art as an audio clip → mp4 carries its sound', { skip: SKIP }, async () => {
  const { probeMedia } = await import('../ffmpeg/probe.js');
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-cover-'));
  try {
    const s = makeSilentVideo(dir, 's.mp4', { dur: 3 });
    const plain = path.join(dir, 'plain.mp3');
    const cover = path.join(dir, 'cover.jpg');
    const sfx = path.join(dir, 'sfx.mp3');
    execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=700:duration=2', '-c:a', 'libmp3lame', plain]);
    execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=orange:s=300x300:d=1', '-frames:v', '1', cover]);
    execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-i', plain, '-i', cover, '-map', '0:a', '-map', '1:v',
      '-c', 'copy', '-disposition:v', 'attached_pic', '-id3v2_version', '3', sfx]);

    const p = await probeMedia(path.join(__dirname, '..', 'resources', 'ffmpeg', 'ffprobe.exe'), sfx);
    assert.equal(p.type, 'audio', 'cover art must not make the file a video');

    const out = path.join(dir, 'out.mp4');
    const clips = [
      makeClip({ sourcePath: s, trackIndex: 0, hasAudio: false }),
      makeClip({ sourcePath: sfx, type: 'audio', trackIndex: 1, startSec: 0.5, outSec: 2, durationSec: p.durationSec, codec: p.codec, width: 0, height: 0, fps: 0 }),
    ];
    const build = buildArgs({ ...makeRequest(clips), outPath: out }, 'libx264');
    const fc = build.args[build.args.indexOf('-filter_complex') + 1];
    assert.doesNotMatch(fc, /\[1:v\]/, 'the cover stream is never part of the picture');
    const { r } = runBuild(build, out);
    assertSuccess(r, out, 'cover-art mp3');
    assert.equal(audioStreamCount(out), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
