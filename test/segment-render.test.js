/**
 * segment-render.test.js — the window-by-window renderer, driven by a fake ffmpeg.
 *
 * The fake records every build it is handed and "writes" a description of the file it
 * would have produced, so the renderer's own probes read back what its commands asked
 * for. That is enough to pin down the rules that matter for the output file:
 *   - a window that fails is retried on safer DECODERS before the encoder ever changes;
 *   - if the encoder must change, every window is re-rendered with it, so the joined
 *     stream never carries two encoders (AV1 track with H.264 inside, or a Main→High
 *     profile switch that WhatsApp/Discord show as a black screen);
 *   - the finished file is checked, and a broken one is reported instead of "done".
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderSegmented, softwareEncoderFor } from '../ffmpeg/segment-render.js';

function clip(startSec, lenSec, over = {}) {
  return {
    sourcePath: 'a.mp4', type: 'video', codec: 'av1',
    inSec: 0, outSec: lenSec, startSec,
    speed: 1, volume: 1, muted: false,
    durationSec: 600, hasAudio: true, fps: 60,
    width: 1920, height: 1080, trackIndex: 0,
    ...over,
  };
}

/** Ten 2-second clips back to back: with 6 clips per window that is two windows. */
function request(over = {}) {
  return {
    clips: Array.from({ length: 10 }, (_, i) => clip(i * 2, 2)),
    output: { width: 1920, height: 1080 },
    target: { kind: 'mp4', height: null, audioFormat: null },
    outPath: 'C:/out/final.mp4',
    ...over,
  };
}

const PROFILE = { h264_nvenc: 'Main', libx264: 'High', av1_nvenc: 'Main', libsvtav1: 'Main' };
const CODEC = (enc) => (/av1/.test(enc) ? 'av1' : 'h264');

function unescapeConcat(line) {
  return line.replace(/^file '/, '').replace(/'$/, '').replace(/\\'/g, "'").replace(/\\\\/g, '\\');
}

/**
 * fail(call) → undefined to succeed, or a result object ({ ok:false, ... }) to return.
 * meta(call) → extra fields merged into a rendered window's video description.
 */
function fakeEnv({ fail = () => undefined, meta = () => ({}), audioScale = 1 } = {}) {
  const files = new Map();
  const calls = [];
  const run = async (_ff, build, sec) => {
    const args = build.args;
    const outPath = args[args.length - 1];
    const call = { args, outPath, sec, index: calls.length };
    calls.push(call);
    const forced = fail(call);
    if (forced) return forced;

    if (args.includes('concat')) {
      const parts = build.concatListContent.trim().split('\n').map(unescapeConcat).map((f) => files.get(f));
      const dur = parts.reduce((s, p) => s + (p.video || p.audio).durationSec, 0);
      // Like the real concat demuxer, the joined file takes the FIRST file's parameters.
      if (parts[0].video) files.set(outPath, { video: { ...parts[0].video, durationSec: dur } });
      else files.set(outPath, { audio: { ...parts[0].audio, durationSec: dur * audioScale } });
    } else if (outPath.endsWith('.wav')) {
      const t = Number(args[args.indexOf('-t') + 1]);
      const ar = Number(args[args.indexOf('-ar') + 1]) || 44100;
      files.set(outPath, { audio: { codec: 'pcm_s16le', sampleRate: ar, channels: 2, durationSec: t } });
    } else if (args[args.indexOf('-c:v') + 1] === 'copy') {
      const ins = args.reduce((acc, a, i) => (a === '-i' ? [...acc, args[i + 1]] : acc), []);
      const v = files.get(ins[0]);
      const a = files.get(ins[1]);
      files.set(outPath, { video: v.video, audio: { codec: 'aac', sampleRate: a.audio.sampleRate, channels: 2, durationSec: a.audio.durationSec } });
    } else {
      const enc = args[args.lastIndexOf('-c:v') + 1];
      call.encoder = enc;
      files.set(outPath, {
        video: {
          codec: CODEC(enc), profile: PROFILE[enc] || 'Main', level: 41,
          width: 1920, height: 1080, pixFmt: 'yuv420p', durationSec: sec, ...meta(call),
        },
      });
    }
    return { ok: true };
  };
  const probe = async (f) => files.get(f) || null;
  return { run, probe, calls, files, deps: { ffmpegPath: 'ffmpeg.exe', run, probe } };
}

const windowCalls = (calls) => calls.filter((c) => c.encoder);
const isCuvid = (c) => c.args.some((a) => /_cuvid$/.test(a));

test('happy path: every window on the chosen encoder, output verified', async () => {
  const env = fakeEnv();
  const r = await renderSegmented(request(), 'h264_nvenc', 20, () => {}, env.deps);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.segments, 2);
  assert.deepEqual(windowCalls(env.calls).map((c) => c.encoder), ['h264_nvenc', 'h264_nvenc']);
  assert.ok(env.files.get('C:/out/final.mp4'), 'final file written');
});

test('a window whose decoder fails is retried on a safer decoder, encoder unchanged', async () => {
  // First attempt at window 1 dies inside the cuvid decoder.
  let failed = false;
  const env = fakeEnv({
    fail: (c) => {
      if (!failed && c.sec === 8 && isCuvid(c)) { failed = true; return { ok: false, error: 'cuvid' }; }
      return undefined;
    },
  });
  const r = await renderSegmented(request(), 'h264_nvenc', 20, () => {}, env.deps);
  assert.equal(r.ok, true, r.error);
  const encs = windowCalls(env.calls).map((c) => c.encoder);
  assert.ok(!encs.includes('libx264'), `no window may switch encoder: ${encs}`);
  assert.ok(r.notes.some((n) => /pencere 2/.test(n)), `the retry is logged: ${r.notes}`);
});

test('if one window cannot use the GPU encoder, EVERY window is re-rendered in software', async () => {
  // Window 1 (8 s long) fails on the GPU encoder at every decode tier.
  const env = fakeEnv({ fail: (c) => (c.sec === 8 && /nvenc/.test(c.args[c.args.lastIndexOf('-c:v') + 1]) ? { ok: false, error: 'nvenc' } : undefined) });
  const r = await renderSegmented(request(), 'h264_nvenc', 20, () => {}, env.deps);
  assert.equal(r.ok, true, r.error);
  // The segments that reach the concat must all come from one encoder.
  const final = env.files.get('C:/out/final.mp4');
  assert.equal(final.video.profile, 'High', 'joined stream is the software encode');
  const lastTwo = windowCalls(env.calls).slice(-2).map((c) => c.encoder);
  assert.deepEqual(lastTwo, ['libx264', 'libx264'], 'both windows re-rendered in software');
  assert.ok(r.notes.some((n) => /libx264/.test(n)), `the switch is logged: ${r.notes}`);
});

test('AV1: the software fallback is an AV1 encoder, never H.264', async () => {
  const env = fakeEnv({ fail: (c) => (c.sec === 8 && /nvenc/.test(c.args[c.args.lastIndexOf('-c:v') + 1]) ? { ok: false, error: 'nvenc' } : undefined) });
  const req = request({ target: { kind: 'mp4', codec: 'av1', height: null, audioFormat: null } });
  const r = await renderSegmented(req, 'av1_nvenc', 20, () => {}, env.deps);
  assert.equal(r.ok, true, r.error);
  const encs = windowCalls(env.calls).map((c) => c.encoder);
  assert.ok(!encs.includes('libx264'), `an AV1 export must not encode H.264: ${encs}`);
  assert.equal(env.files.get('C:/out/final.mp4').video.codec, 'av1');
});

test('softwareEncoderFor keeps the codec family', () => {
  assert.equal(softwareEncoderFor('av1_nvenc'), 'libsvtav1');
  assert.equal(softwareEncoderFor('av1_qsv'), 'libsvtav1');
  assert.equal(softwareEncoderFor('h264_nvenc'), 'libx264');
  assert.equal(softwareEncoderFor('h264_amf'), 'libx264');
});

test('segments that disagree on stream parameters are re-rendered in software', async () => {
  // Every window "succeeds", but one comes back with a different profile — a joined
  // stream would switch profile mid-file.
  const env = fakeEnv({ meta: (c) => (c.sec === 8 && c.encoder === 'h264_nvenc' ? { profile: 'High' } : {}) });
  const r = await renderSegmented(request(), 'h264_nvenc', 20, () => {}, env.deps);
  assert.equal(r.ok, true, r.error);
  const lastTwo = windowCalls(env.calls).slice(-2).map((c) => c.encoder);
  assert.deepEqual(lastTwo, ['libx264', 'libx264']);
});

test('each window of sound is padded to its picture, not to the planned length', async () => {
  // A window's video rounds to whole frames; padding the audio to the same length keeps
  // the seams of the two streams together however many windows there are.
  const env = fakeEnv({ meta: (c) => ({ durationSec: c.sec + 0.01 }) });
  const r = await renderSegmented(request(), 'h264_nvenc', 20, () => {}, env.deps);
  assert.equal(r.ok, true, r.error);
  const wavs = env.calls.filter((c) => c.outPath.endsWith('.wav') && !c.args.includes('concat'));
  assert.deepEqual(wavs.map((c) => Number(c.args[c.args.indexOf('-t') + 1])), [12.01, 8.01]);
});

test('a finished file whose sound is shorter than its picture is reported, not "done"', async () => {
  const env = fakeEnv({ audioScale: 0.8 });
  const r = await renderSegmented(request(), 'h264_nvenc', 20, () => {}, env.deps);
  assert.equal(r.ok, false);
  assert.match(r.error, /ses/i);
});

test('every window but the last is padded to its full length; the last is not', async () => {
  // A gap at the end of a window used to vanish, pulling every later window forward.
  const env = fakeEnv();
  const r = await renderSegmented(request(), 'h264_nvenc', 20, () => {}, env.deps);
  assert.equal(r.ok, true, r.error);
  // The fake cannot see padVideoToSec directly; the base canvas length shows it.
  const bases = windowCalls(env.calls).map((c) => {
    const fc = c.args[c.args.indexOf('-filter_complex') + 1];
    const m = fc.match(/color=c=black:[^;]*:d=([\d.]+)/);
    return m ? Number(m[1]) : null;
  });
  assert.deepEqual(bases, [12, 8]);
});

test('a window whose picture is shorter than the window is reported', async () => {
  const env = fakeEnv({ meta: (c) => (c.sec === 12 ? { durationSec: 9 } : {}) });
  const r = await renderSegmented(request(), 'h264_nvenc', 20, () => {}, env.deps);
  assert.equal(r.ok, false);
  assert.match(r.error, /pencere 1/);
  assert.ok(!windowCalls(env.calls).some((c) => c.encoder === 'libx264'), 'a graph bug is not retried in software');
});

test('window sound is taken from the composite graph', async () => {
  // A transition run in the first window: the single pass crossfades its sound, so the
  // window sound must too.
  const req = request();
  req.clips[3] = { ...req.clips[3], transitionIn: { type: 'fade', durationSec: 0.5 } };
  const env = fakeEnv();
  const r = await renderSegmented(req, 'h264_nvenc', 20, () => {}, env.deps);
  assert.equal(r.ok, true, r.error);
  const firstWav = env.calls.find((c) => c.outPath.endsWith('seg-0000.wav'));
  assert.match(firstWav.args[firstWav.args.indexOf('-filter_complex') + 1], /acrossfade/);
});

test('on the last window, a sound clip may run past the picture', async () => {
  const req = request();
  req.clips.push(clip(15, 8, { type: 'audio', trackIndex: 1 }));   // ends at 23, picture at 20
  // The last window spans [12, 23] but, unpadded, its picture ends with the last video clip.
  const env = fakeEnv({ meta: (c) => (c.sec === 11 ? { durationSec: 8 } : {}) });
  const r = await renderSegmented(req, 'h264_nvenc', 23, () => {}, env.deps);
  assert.equal(r.ok, true, r.error);
  const final = env.files.get('C:/out/final.mp4');
  assert.ok(Math.abs(final.audio.durationSec - (final.video.durationSec + 3)) < 1e-6,
    `audio ${final.audio.durationSec}, video ${final.video.durationSec}`);
});

test('cancel stops at once — no retries, no software pass', async () => {
  const env = fakeEnv({ fail: (c) => (c.encoder === undefined && !c.args.includes('concat') && !c.outPath.endsWith('.wav') ? { ok: false, cancelled: true } : undefined) });
  const r = await renderSegmented(request(), 'h264_nvenc', 20, () => {}, env.deps);
  assert.equal(r.cancelled, true);
  assert.equal(env.calls.length, 1);
});

test('every window renders at the project frame rate, not its own', async () => {
  // "Orijinal" fps resolves from the clips in the build. Per window that meant a window of
  // 30 fps clips (or only an image, or nothing) came out at a different rate from the
  // rest, and the joined file changed frame rate mid-stream.
  const req = request();
  req.clips = req.clips.map((c, i) => ({ ...c, fps: i < 6 ? 60 : 30 }));
  const env = fakeEnv();
  const r = await renderSegmented(req, 'h264_nvenc', 20, () => {}, env.deps);
  assert.equal(r.ok, true, r.error);
  const rates = windowCalls(env.calls).map((c) => {
    const fc = c.args[c.args.indexOf('-filter_complex') + 1];
    return fc.match(/color=c=black:[^;]*:r=(\d+)/)[1];
  });
  assert.deepEqual(rates, ['60', '60']);
});

test('only MP4 exports are rendered window by window', async () => {
  // A GIF or audio export through the window path wrote GIF/MP3 data into .mp4 window
  // files, and the join produced nothing usable. Those builds stay single pass.
  const { shouldSegment } = await import('../ffmpeg/segment-render.js');
  const big = request();
  assert.equal(shouldSegment(big, { mode: 'encode' }), true);
  assert.equal(shouldSegment({ ...big, target: { kind: 'audio', audioFormat: 'mp3' } }, { mode: 'encode' }), false);
  assert.equal(shouldSegment({ ...big, target: { kind: 'gif', height: 480, fps: 15 } }, { mode: 'encode' }), false);
  assert.equal(shouldSegment(big, { mode: 'copy' }), false);
  assert.equal(shouldSegment({ ...big, clips: big.clips.slice(0, 7) }, { mode: 'encode' }), false);
});
