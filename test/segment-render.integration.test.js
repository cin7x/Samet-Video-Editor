/**
 * segment-render.integration.test.js — the window-by-window export, end to end with real
 * ffmpeg. Skipped when the bundled binaries are absent.
 *
 * Each case is a report from use: sound that ended early or ran long once a project
 * passed 8 clips, and picture that froze or went black on WhatsApp/Discord from some
 * point on.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSegmented } from '../ffmpeg/segment-render.js';
import { runFfmpeg } from '../ffmpeg/runner.js';
import { probeStreams } from '../ffmpeg/probe.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FFMPEG = path.join(__dirname, '..', 'resources', 'ffmpeg', 'ffmpeg.exe');
const FFPROBE = path.join(__dirname, '..', 'resources', 'ffmpeg', 'ffprobe.exe');
const SKIP = existsSync(FFMPEG) && existsSync(FFPROBE) ? false : 'ffmpeg binary not present';
const W = 320, H = 240;

function hasEncoder(name) {
  if (SKIP) return false;
  const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=256x256:d=0.1',
    '-c:v', name, '-f', 'null', '-'], { encoding: 'utf8' });
  return r.status === 0;
}

function source(dir, name, { dur = 4, rate = 48000 } = {}) {
  const p = path.join(dir, name);
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `testsrc=duration=${dur}:size=${W}x${H}:rate=60`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${dur}:sample_rate=${rate}`,
    '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ar', String(rate), p]);
  return p;
}

function clip(over) {
  return {
    type: 'video', inSec: 0, outSec: 2, durationSec: 4, startSec: 0,
    speed: 1, volume: 1, muted: false, transform: null,
    width: W, height: H, fps: 60, codec: 'h264', hasAudio: true, trackIndex: 0, ...over,
  };
}

function request(clips, outPath, target = {}) {
  return { clips, output: { width: W, height: H }, target: { kind: 'mp4', height: null, audioFormat: null, ...target }, outPath };
}

const deps = (run = runFfmpeg) => ({ ffmpegPath: FFMPEG, run, probe: (f) => probeStreams(FFPROBE, f) });

/** Decoder complaints while reading the whole file. */
function decodeErrors(file) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-i', file, '-f', 'null', '-'], { encoding: 'utf8' });
  return (r.stderr || '').trim();
}

/** profile_idc of every H.264 SPS in the file (avcC + in-band). */
function spsProfiles(file) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-i', file, '-c', 'copy', '-bsf:v', 'trace_headers', '-f', 'null', '-'], { encoding: 'utf8' });
  return [...(r.stderr || '').matchAll(/profile_idc\s+\d+ = (\d+)/g)].map((m) => Number(m[1]));
}

test('sound stays whole when a window is silent and the music is 44.1 kHz', { skip: SKIP, timeout: 180000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-segit-'));
  try {
    const game = source(dir, 'game.mp4', { rate: 48000 });
    const music = source(dir, 'music.mp4', { rate: 44100 });
    // Ten 2-second clips → windows [0,12] and [12,20]. The first window is all muted (its
    // WAV used to be 44.1 kHz anullsrc), the second is 44.1 kHz music.
    const clips = Array.from({ length: 10 }, (_, i) => clip({
      sourcePath: i >= 6 ? music : game, startSec: i * 2, muted: i < 6,
    }));
    const out = path.join(dir, 'out.mp4');
    const r = await renderSegmented(request(clips, out), 'libx264', 20, () => {}, deps());
    assert.equal(r.ok, true, r.error);
    const s = await probeStreams(FFPROBE, out);
    assert.ok(Math.abs(s.video.durationSec - 20) < 0.1, `video ${s.video.durationSec}`);
    assert.ok(Math.abs(s.audio.durationSec - s.video.durationSec) < 0.1,
      `audio ${s.audio.durationSec}s against video ${s.video.durationSec}s`);
    assert.equal(s.audio.sampleRate, 48000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('odd clip lengths do not let sound drift from picture across windows', { skip: SKIP, timeout: 180000 }, async () => {
  // Window edges that fall between frames: each window's picture rounds to whole frames.
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-segit-'));
  try {
    const game = source(dir, 'game.mp4');
    let t = 0;
    const clips = Array.from({ length: 14 }, () => {
      const c = clip({ sourcePath: game, startSec: t, outSec: 1.013 });
      t += 1.013;
      return c;
    });
    const out = path.join(dir, 'out.mp4');
    const r = await renderSegmented(request(clips, out), 'libx264', t, () => {}, deps(), { maxClips: 3, maxWindowSec: 60 });
    assert.equal(r.ok, true, r.error);
    assert.ok(r.segments >= 4, `expected several windows, got ${r.segments}`);
    const s = await probeStreams(FFPROBE, out);
    assert.ok(Math.abs(s.audio.durationSec - s.video.durationSec) < 0.05,
      `audio ${s.audio.durationSec}s against video ${s.video.durationSec}s`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const NVENC = hasEncoder('h264_nvenc');
test('a window that fails on NVENC does not leave a profile switch in the file', { skip: SKIP || (!NVENC && 'h264_nvenc not available'), timeout: 180000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-segit-'));
  try {
    const game = source(dir, 'game.mp4');
    const clips = Array.from({ length: 10 }, (_, i) => clip({ sourcePath: game, startSec: i * 2 }));
    const out = path.join(dir, 'out.mp4');
    // Window 2 (8 s) dies on the GPU encoder whatever the decoder — as an AV1 capture can.
    const run = (ff, build, sec, onP) => {
      const enc = build.args[build.args.lastIndexOf('-c:v') + 1];
      if (sec === 8 && /nvenc/.test(enc)) return Promise.resolve({ ok: false, error: 'simulated nvenc failure' });
      return runFfmpeg(ff, build, sec, onP);
    };
    const r = await renderSegmented(request(clips, out), 'h264_nvenc', 20, () => {}, deps(run));
    assert.equal(r.ok, true, r.error);
    assert.equal(new Set(spsProfiles(out)).size, 1, `one H.264 profile throughout, got ${spsProfiles(out)}`);
    assert.equal(decodeErrors(out), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const AV1_NVENC = hasEncoder('av1_nvenc');
test('AV1: a window that fails on the GPU never puts H.264 into the AV1 track', { skip: SKIP || (!AV1_NVENC && 'av1_nvenc not available'), timeout: 300000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-segit-'));
  try {
    const game = source(dir, 'game.mp4');
    const clips = Array.from({ length: 10 }, (_, i) => clip({ sourcePath: game, startSec: i * 2 }));
    const out = path.join(dir, 'out.mp4');
    const run = (ff, build, sec, onP) => {
      const enc = build.args[build.args.lastIndexOf('-c:v') + 1];
      if (sec === 8 && /nvenc/.test(enc)) return Promise.resolve({ ok: false, error: 'simulated nvenc failure' });
      return runFfmpeg(ff, build, sec, onP);
    };
    const r = await renderSegmented(request(clips, out, { codec: 'av1' }), 'av1_nvenc', 20, () => {}, deps(run));
    assert.equal(r.ok, true, r.error);
    assert.equal((await probeStreams(FFPROBE, out)).video.codec, 'av1');
    assert.equal(decodeErrors(out), '', 'the whole file must decode');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Segmented must equal single pass
//
// The window renderer exists for memory and command-line length, not to change the
// result. Each case renders one project both ways and compares the files: stream
// lengths, and the loudness envelope second by second. The audio carries a pulse
// pattern that never repeats, so a shift or a missing/extra sound shows up as a
// difference in the second it happens.
// ---------------------------------------------------------------------------
import { buildArgs } from '../ffmpeg/command-builder.js';

function pulseSource(dir) {
  const p = path.join(dir, 'pulse.mp4');
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `testsrc=duration=60:size=${W}x${H}:rate=60`,
    '-f', 'lavfi', '-i', "aevalsrc='sin(2*PI*440*t)*lt(mod(t*t,1.3),0.15)':s=48000:d=60",
    '-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', p]);
  return p;
}

/** Mean absolute amplitude in 10 ms bins. */
function envelope(file) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '8000', '-f', 'f32le', '-'], { maxBuffer: 1 << 28 });
  const b = r.stdout;
  const a = new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4));
  const env = [];
  for (let i = 0; i + 80 <= a.length; i += 80) {
    let s = 0;
    for (let j = 0; j < 80; j++) s += Math.abs(a[i + j]);
    env.push(s / 80);
  }
  return env;
}

/** Seconds whose envelopes differ by more than 20 % of their combined energy. */
function differingSeconds(refEnv, env) {
  const bad = [];
  const n = Math.max(refEnv.length, env.length);
  for (let c = 0; c < n; c += 100) {
    let diff = 0, sum = 0;
    for (let i = c; i < c + 100; i++) {
      const x = refEnv[i] || 0, y = env[i] || 0;
      diff += Math.abs(x - y); sum += x + y;
    }
    if (sum > 0.5 && diff / sum > 0.2) bad.push(c / 100);
  }
  return bad;
}

async function assertSegmentedMatchesSingle(label, clips) {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-segeq-'));
  try {
    const src = pulseSource(dir);
    const cs = clips.map((c) => ({ ...c, sourcePath: src }));
    const total = Math.max(...cs.map((c) => c.startSec + (c.outSec - c.inSec)));
    const one = path.join(dir, 'single.mp4');
    const seg = path.join(dir, 'seg.mp4');
    const req = (out) => ({ ...request(cs, out), forceEncode: true });

    const r1 = await runFfmpeg(FFMPEG, buildArgs(req(one), 'libx264'), total, () => {});
    assert.equal(r1.ok, true, `${label}: single pass failed: ${r1.error}`);
    const r2 = await renderSegmented(req(seg), 'libx264', total, () => {}, deps());
    assert.equal(r2.ok, true, `${label}: segmented failed: ${r2.error}`);
    assert.ok(r2.segments >= 2, `${label}: expected several windows`);

    const s1 = await probeStreams(FFPROBE, one);
    const s2 = await probeStreams(FFPROBE, seg);
    assert.ok(Math.abs(s1.video.durationSec - s2.video.durationSec) < 0.05,
      `${label}: picture ${s2.video.durationSec}s, single pass ${s1.video.durationSec}s`);
    assert.ok(Math.abs(s1.audio.durationSec - s2.audio.durationSec) < 0.05,
      `${label}: sound ${s2.audio.durationSec}s, single pass ${s1.audio.durationSec}s`);
    const bad = differingSeconds(envelope(one), envelope(seg));
    assert.deepEqual(bad, [], `${label}: sound differs from the single pass in seconds ${bad}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Ten 2-second clips, each from a different part of the source. */
const tenClips = () => Array.from({ length: 10 }, (_, i) => clip({ inSec: i * 4, outSec: i * 4 + 2, startSec: i * 2 }));

test('segmented = single: plain timeline', { skip: SKIP, timeout: 180000 }, async () => {
  await assertSegmentedMatchesSingle('plain', tenClips());
});

test('segmented = single: a gap where a window ends is kept, not swallowed', { skip: SKIP, timeout: 180000 }, async () => {
  // Clip 7 onward starts 3 s later. The window ending before the gap used to come out
  // 3 s short, pulling everything after it forward — and the sound, padded to the full
  // window, drifted 3 s from the picture.
  const c = tenClips().map((x, i) => (i >= 6 ? { ...x, startSec: x.startSec + 3 } : x));
  await assertSegmentedMatchesSingle('gap', c);
});

test('segmented = single: sound through a transition', { skip: SKIP, timeout: 180000 }, async () => {
  // The window sound pass ignored transitions, so the run's audio was not crossfaded or
  // compacted: 500 ms behind the picture through the run.
  const c = tenClips();
  c[3] = { ...c[3], transitionIn: { type: 'fade', durationSec: 0.5 } };
  await assertSegmentedMatchesSingle('transition', c);
});

test('segmented = single: volume keyframes are applied', { skip: SKIP, timeout: 180000 }, async () => {
  // The window sound pass only read the static volume, so a clip faded to silence with
  // keyframes was heard at full volume in a segmented export.
  const c = tenClips();
  c[7] = { ...c[7], keyframes: { volume: [{ t: 0, v: 0 }, { t: 2, v: 0 }] } };
  await assertSegmentedMatchesSingle('volume keyframes', c);
});

test('segmented = single: a sound clip that runs past the last picture', { skip: SKIP, timeout: 180000 }, async () => {
  const c = tenClips();
  c.push(clip({ type: 'audio', inSec: 30, outSec: 38, startSec: 15, trackIndex: 1 }));
  await assertSegmentedMatchesSingle('audio past video', c);
});

test('segmented = single: a gap longer than a window (an empty window)', { skip: SKIP, timeout: 300000 }, async () => {
  // Windows are capped at 60 s, so a 70 s gap becomes a window with no clips at all.
  const c = tenClips().map((x, i) => (i >= 6 ? { ...x, startSec: x.startSec + 70 } : x));
  await assertSegmentedMatchesSingle('empty window', c);
});

test('segmented = single: windows of different source frame rates ("Orijinal" fps)', { skip: SKIP, timeout: 300000 }, async () => {
  // The single pass renders everything at the highest source rate. Per window, a window
  // of 30 fps clips came out at 30 and the joined file changed rate at that seam.
  const c = tenClips().map((x, i) => (i >= 6 ? { ...x, fps: 30 } : x));
  await assertSegmentedMatchesSingle('mixed fps', c);
});

// ---------------------------------------------------------------------------
// Stream-copy compatibility, read from real files
// ---------------------------------------------------------------------------
import { copyIncompatibility } from '../ffmpeg/copy-compat.js';

function h264Source(dir, name, profile) {
  const p = path.join(dir, name);
  execFileSync(FFMPEG, ['-y', '-loglevel', 'error',
    '-f', 'lavfi', '-i', `testsrc=duration=2:size=${W}x${H}:rate=60`,
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2:sample_rate=48000',
    '-shortest', '-c:v', 'libx264', '-profile:v', profile, '-pix_fmt', 'yuv420p', '-c:a', 'aac', p]);
  return p;
}

test('copy check: same codec/size/fps but another profile is refused; a twin recording is not', { skip: SKIP, timeout: 120000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-copy-'));
  try {
    const high1 = await probeStreams(FFPROBE, h264Source(dir, 'h1.mp4', 'high'));
    const high2 = await probeStreams(FFPROBE, h264Source(dir, 'h2.mp4', 'high'));
    const main = await probeStreams(FFPROBE, h264Source(dir, 'm.mp4', 'main'));
    assert.equal(copyIncompatibility([high1, high2]), null, 'two recordings with one setting may be copied');
    assert.ok(copyIncompatibility([high1, main]), 'a profile switch must force a re-encode');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('audio export = the MP4 export\'s sound (transition + volume keyframes)', { skip: SKIP, timeout: 180000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'samet-aexp-'));
  try {
    const src = pulseSource(dir);
    const cs = tenClips().slice(0, 5).map((c) => ({ ...c, sourcePath: src }));
    cs[2] = { ...cs[2], transitionIn: { type: 'fade', durationSec: 0.5 } };
    cs[4] = { ...cs[4], keyframes: { volume: [{ t: 0, v: 0 }, { t: 2, v: 0 }] } };
    const mp4 = path.join(dir, 'v.mp4');
    const wav = path.join(dir, 'a.wav');
    const r1 = await runFfmpeg(FFMPEG, buildArgs({ ...request(cs, mp4), forceEncode: true }, 'libx264'), 10, () => {});
    assert.equal(r1.ok, true, r1.error);
    const r2 = await runFfmpeg(FFMPEG, buildArgs(request(cs, wav, { kind: 'audio', audioFormat: 'wav' }), 'libx264'), 10, () => {});
    assert.equal(r2.ok, true, r2.error);
    const bad = differingSeconds(envelope(mp4), envelope(wav));
    assert.deepEqual(bad, [], `audio export differs from the MP4 sound in seconds ${bad}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
