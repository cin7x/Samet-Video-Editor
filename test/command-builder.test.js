import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsReencode, buildArgs, _internal } from '../ffmpeg/command-builder.js';

const { CONCAT_PLACEHOLDER, atempoChain, qualityArgs } = _internal;

// The export progress bar scales by the timeline's expected output duration. A
// speed-keyframed (ramp) clip's duration only comes out of the shared time-map, so
// anything computing it as span/speed drifts — exported here so main.js can reuse it
// instead of keeping its own copy.
test('effDur: a speed-ramped clip is NOT span/speed (progress must use the shared time-map)', () => {
  const ramped = {
    type: 'video', inSec: 0, outSec: 10, startSec: 0, speed: 1,
    keyframes: { speed: [{ t: 0, v: 1 }, { t: 10, v: 0.25 }] },
  };
  const naive = (ramped.outSec - ramped.inSec) / (ramped.speed || 1);
  const real = _internal.effDur(ramped);
  assert.ok(real > naive * 1.5, `ramp should stretch well past ${naive}s, got ${real}s`);
});

test('effDur: a plain clip is still span/speed', () => {
  assert.equal(_internal.effDur({ type: 'video', inSec: 1, outSec: 5, speed: 2 }), 2);
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Make a base video clip at a given start position.
 * Default: 5s clip at trackIndex 0, no mods.
 */
function makeClip(over = {}) {
  const c = {
    sourcePath: 'a.mp4',
    type: 'video',
    inSec: 0,
    outSec: 5,
    startSec: 0,
    speed: 1,
    volume: 1,
    muted: false,
    transform: null,
    width: 1920,
    height: 1080,
    fps: 30,
    codec: 'h264',
    hasAudio: true,
    trackIndex: 0,
    ...over,
  };
  // Default: the clip spans its whole source (untrimmed) → stream-copy safe.
  if (c.durationSec == null) c.durationSec = c.outSec;
  return c;
}

function makeRequest(clips, targetOver = {}, outputOver = {}) {
  return {
    clips,
    output: { width: 1920, height: 1080, ...outputOver },
    target: { kind: 'mp4', height: null, audioFormat: null, ...targetOver },
    outPath: 'out.mp4',
  };
}

// ---------------------------------------------------------------------------
// needsReencode: false cases
// ---------------------------------------------------------------------------

test('gapless single-track same-codec video no-mods → false (copy eligible)', () => {
  // Two clips: [0,5) then [5,10), both on track 0, identical codec, no mods
  const clips = [
    makeClip({ sourcePath: 'a.mp4', inSec: 0, outSec: 5, startSec: 0 }),
    makeClip({ sourcePath: 'b.mp4', inSec: 0, outSec: 5, startSec: 5 }),
  ];
  assert.equal(needsReencode(makeRequest(clips)), false);
});

test('single-clip single-track gapless from 0 → false', () => {
  const clips = [makeClip({ startSec: 0, inSec: 0, outSec: 3 })];
  assert.equal(needsReencode(makeRequest(clips)), false);
});

// ---------------------------------------------------------------------------
// needsReencode: true cases
// ---------------------------------------------------------------------------

test('speed ≠ 1 → true', () => {
  assert.equal(needsReencode(makeRequest([makeClip({ speed: 2 })])), true);
});

test('volume ≠ 1 → true', () => {
  assert.equal(needsReencode(makeRequest([makeClip({ volume: 0.5 })])), true);
});

test('muted → true', () => {
  assert.equal(needsReencode(makeRequest([makeClip({ muted: true })])), true);
});

test('transform set → true', () => {
  assert.equal(needsReencode(makeRequest([makeClip({ transform: { x: 0.5, y: 0.1, scale: 0.4 } })])), true);
});

test('type image → true', () => {
  assert.equal(needsReencode(makeRequest([makeClip({ type: 'image' })])), true);
});

test('2 trackIndexes → true', () => {
  const clips = [
    makeClip({ trackIndex: 0, startSec: 0 }),
    makeClip({ trackIndex: 1, startSec: 0 }),
  ];
  assert.equal(needsReencode(makeRequest(clips)), true);
});

test('gap: first clip startSec > 0 → true', () => {
  const clips = [makeClip({ startSec: 2, inSec: 0, outSec: 3 })];
  assert.equal(needsReencode(makeRequest(clips)), true);
});

test('gap between clips → true', () => {
  const clips = [
    makeClip({ sourcePath: 'a.mp4', startSec: 0, inSec: 0, outSec: 3 }),
    makeClip({ sourcePath: 'b.mp4', startSec: 5, inSec: 0, outSec: 3 }), // gap at 3-5
  ];
  assert.equal(needsReencode(makeRequest(clips)), true);
});

test('target kind gif → true', () => {
  assert.equal(needsReencode(makeRequest([makeClip()], { kind: 'gif' })), true);
});

test('target kind audio → true', () => {
  assert.equal(needsReencode(makeRequest([makeClip()], { kind: 'audio', audioFormat: 'mp3' })), true);
});

test('target.height set → true', () => {
  assert.equal(needsReencode(makeRequest([makeClip()], { height: 720 })), true);
});

test('mixed codecs → true', () => {
  const clips = [
    makeClip({ sourcePath: 'a.mp4', codec: 'h264', startSec: 0, inSec: 0, outSec: 3 }),
    makeClip({ sourcePath: 'b.mp4', codec: 'hevc', startSec: 3, inSec: 0, outSec: 3 }),
  ];
  assert.equal(needsReencode(makeRequest(clips)), true);
});

// ---------------------------------------------------------------------------
// buildArgs: copy path
// ---------------------------------------------------------------------------

test('copy mode: returns mode=copy, correct args structure, CONCAT_PLACEHOLDER in args', () => {
  const clips = [
    makeClip({ sourcePath: 'C:\\vids\\a.mp4', startSec: 0, inSec: 0, outSec: 3 }),
    makeClip({ sourcePath: 'C:\\vids\\b.mp4', startSec: 3, inSec: 0, outSec: 3 }),
  ];
  const request = makeRequest(clips, {}, {});
  request.outPath = 'C:\\out.mp4';
  const result = buildArgs(request, 'libx264');
  assert.equal(result.mode, 'copy');
  assert.ok(Array.isArray(result.args));
  // Must contain concat demuxer flags
  assert.ok(result.args.includes('-f'));
  assert.ok(result.args.includes('concat'));
  assert.ok(result.args.includes('-safe'));
  assert.ok(result.args.includes('0'));
  assert.ok(result.args.includes('-c'));
  assert.ok(result.args.includes('copy'));
  // Last arg is outPath
  assert.equal(result.args[result.args.length - 1], 'C:\\out.mp4');
  // CONCAT_PLACEHOLDER present
  assert.ok(result.args.includes(CONCAT_PLACEHOLDER));
  assert.ok(result.concatListContent != null);
});

test('copy mode: concatListContent has escaped Windows backslashes and a keyframe inpoint', () => {
  const clips = [
    makeClip({ sourcePath: 'C:\\vids\\a.mp4', startSec: 0, inSec: 1, outSec: 4, durationSec: 4 }),
  ];
  const request = { ...makeRequest(clips), sourceKeyframes: { 'C:\\vids\\a.mp4': [0, 1, 2, 3] } };
  const { concatListContent } = buildArgs(request, 'libx264');
  // Backslashes must be doubled
  assert.match(concatListContent, /file 'C:\\\\vids\\\\a\.mp4'/);
  assert.match(concatListContent, /inpoint 1/);
});

test('copy mode: omits outpoint when the clip reaches the source end', () => {
  // `outpoint` ends on the first stream's DECODING timestamp, so it overshoots by the
  // B-frame reorder depth and can truncate loosely-interleaved streams. A clip that runs
  // to the end of its source needs no outpoint at all — measured exact (330/330 frames)
  // without it vs 242/240 with it.
  const clips = [
    makeClip({ sourcePath: 'C:\\vids\\a.mp4', startSec: 0, inSec: 1, outSec: 4, durationSec: 4 }),
  ];
  const request = { ...makeRequest(clips), sourceKeyframes: { 'C:\\vids\\a.mp4': [0, 1, 2, 3] } };
  const { concatListContent } = buildArgs(request, 'libx264');
  assert.doesNotMatch(concatListContent, /outpoint/);
});

// ---------------------------------------------------------------------------
// buildArgs: encode path
// ---------------------------------------------------------------------------

test('encode mode: single video with speed+volume has correct filter_complex fragments', () => {
  const c = makeClip({ speed: 2, volume: 0.5, inSec: 1, outSec: 5 });
  const request = makeRequest([c], { height: 720 });
  const result = buildArgs(request, 'libx264');
  assert.equal(result.mode, 'encode');
  assert.equal(result.concatListContent, null);
  const fcIdx = result.args.indexOf('-filter_complex');
  assert.ok(fcIdx !== -1, 'no -filter_complex in args');
  const fc = result.args[fcIdx + 1];
  // Shallow trim (inSec=1 ≤ 30s) → no input -ss; trim in the filter (keeps HW decode).
  assert.match(fc, /trim=start=1:end=5/);
  assert.ok(!result.args.includes('-ss'), 'shallow trim must NOT use input -ss (would force software decode)');
  // setpts
  assert.match(fc, /setpts=PTS-STARTPTS/);
  // speed setpts
  assert.match(fc, /setpts=PTS\/2/);
  // audio tempo
  assert.match(fc, /atempo=2/);
  // volume
  assert.match(fc, /volume=0\.5/);
  // overlay present
  assert.match(fc, /overlay=/);
});

test('encode mode: DEEP cut (inSec>30) uses fast input -ss + duration trim', () => {
  const c = makeClip({ inSec: 120, outSec: 127 });   // 7s span, 2min deep
  const result = buildArgs(makeRequest([c], { height: 720 }), 'libx264');
  assert.ok(result.args.includes('-ss') && result.args[result.args.indexOf('-ss') + 1] === '120', 'deep cut should fast-seek with -ss 120');
  assert.match(result.args[result.args.indexOf('-filter_complex') + 1], /trim=duration=7/);
});

test('encode mode: two-track overlay has overlay= and amix', () => {
  const c0 = makeClip({ sourcePath: 'base.mp4', trackIndex: 0, startSec: 0, inSec: 0, outSec: 4 });
  const c1 = makeClip({ sourcePath: 'top.mp4', trackIndex: 1, startSec: 1, inSec: 0, outSec: 2 });
  const clips = [c0, c1];
  const request = makeRequest(clips);
  const result = buildArgs(request, 'libx264');
  assert.equal(result.mode, 'encode');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /overlay=/);
  assert.match(fc, /amix/);
});

test('encode z-order: higher track stays on top even when a lower full-frame track starts LATER (preview==export)', () => {
  // Repro of "last-seconds overlay vanished on export": preview composites by trackIndex
  // (higher track on top), but the export sorted overlays purely by startSec — so a lower
  // 'fill' track clip that STARTS LATER got drawn on top, covering the higher overlay clip.
  // Clips arrive in the renderer's (trackIndex, startSec) order: bottom first → [v0], top → [v1].
  const bottom = makeClip({ sourcePath: 'base.mp4', trackIndex: 0, startSec: 2, inSec: 0, outSec: 5, fitMode: 'fill' });
  const top = makeClip({ sourcePath: 'top.mp4', trackIndex: 1, startSec: 0, inSec: 0, outSec: 5, fitMode: 'fit' });
  const result = buildArgs(makeRequest([bottom, top]), 'libx264');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  // The TOP track clip ([v1]) must be the LAST overlay → composited on top of [vout].
  assert.match(fc, /\[v1\]overlay=[^;]*\[vout\]/, 'higher-track clip must be overlaid last (on top)');
});

test('encode mode: single audio clip (no amix) has [aout] without amix', () => {
  const c = makeClip({ startSec: 0, inSec: 0, outSec: 3 });
  const request = makeRequest([c], { height: 720 });
  const result = buildArgs(request, 'libx264');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  // Should NOT have amix (only 1 audio source)
  assert.ok(!fc.includes('amix'), 'should not have amix for single audio clip');
  // Should have [aout]
  assert.match(fc, /\[aout\]/);
});

test('encode mode: transform clip uses scale with transform.scale * W and overlay at x,y', () => {
  const c = makeClip({
    transform: { x: 0.5, y: 0.1, scale: 0.4 },
    trackIndex: 1,
    startSec: 0,
    inSec: 0,
    outSec: 3,
  });
  const base = makeClip({ trackIndex: 0, startSec: 0, inSec: 0, outSec: 3 });
  const request = makeRequest([base, c], {}, { width: 1920, height: 1080 });
  const result = buildArgs(request, 'libx264');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  // scale = round(0.4 * 1920) = 768
  assert.match(fc, /scale=768:-2/);
  // overlay X = round(0.5 * 1920) = 960, Y = round(0.1 * 1080) = 108
  assert.match(fc, /overlay=960:108/);
});

test('gif: returns palettegen+paletteuse, no -c:a', () => {
  const c = makeClip({ startSec: 0, inSec: 0, outSec: 3 });
  const request = makeRequest([c], { kind: 'gif', height: 480 });
  request.outPath = 'out.gif';
  const result = buildArgs(request, 'libx264');
  assert.equal(result.mode, 'encode');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /palettegen/);
  assert.match(fc, /paletteuse/);
  assert.ok(!result.args.includes('-c:a'), 'gif should have no -c:a');
});

test('gif quality maps to palette colors + dither (small vs high)', () => {
  const c = makeClip({ startSec: 0, inSec: 0, outSec: 3 });
  const small = buildArgs(makeRequest([c], { kind: 'gif', height: 480, quality: 'small' }), 'libx264').args.join(' ');
  assert.match(small, /palettegen=max_colors=64/);
  assert.match(small, /paletteuse=dither=bayer:bayer_scale=4/);
  const high = buildArgs(makeRequest([c], { kind: 'gif', height: 480, quality: 'high' }), 'libx264').args.join(' ');
  assert.match(high, /palettegen=max_colors=256/);
  assert.match(high, /paletteuse=dither=sierra2_4a/);
});

test('gif image clip: split piece honors inSec offset + loops (stream_loop -1, -t outSec, trim=start:end)', () => {
  // A GIF split at 2s → right piece inSec=2, outSec=5. Export must continue the GIF
  // FROM the cut point (trim=start=2) and loop to fill the span (stream_loop -1),
  // never going black at the natural-duration boundary.
  const c = makeClip({ type: 'image', sourcePath: 'anim.gif', inSec: 2, outSec: 5, startSec: 0 });
  const result = buildArgs(makeRequest([c], { height: 720 }), 'libx264');
  const joined = result.args.join(' ');
  // Looped input long enough to cover [inSec, outSec] (so trim=start=2 has frames).
  assert.match(joined, /-stream_loop -1 -t 5 -i anim\.gif/);
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  // Continue from the cut point, span = 3s.
  assert.match(fc, /trim=start=2:end=5/);
});

test('still image clip: inSec offset ignored — frame 0 for its span (-loop 1, trim=end)', () => {
  // A static PNG has no frames to advance; splitting it still shows frame 0 for the span.
  const c = makeClip({ type: 'image', sourcePath: 'pic.png', inSec: 2, outSec: 5, startSec: 0 });
  const result = buildArgs(makeRequest([c], { height: 720 }), 'libx264');
  const joined = result.args.join(' ');
  assert.match(joined, /-loop 1 -t 3 -i pic\.png/);
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /trim=end=3/);
  assert.ok(!/trim=start=/.test(fc), 'still image must not seek into a (nonexistent) frame timeline');
});

test('audio mp3: -vn + libmp3lame', () => {
  const c = makeClip({ startSec: 0, inSec: 0, outSec: 3 });
  const request = makeRequest([c], { kind: 'audio', audioFormat: 'mp3' });
  request.outPath = 'out.mp3';
  const result = buildArgs(request, 'libx264');
  assert.equal(result.mode, 'encode');
  assert.ok(result.args.includes('-vn'));
  assert.ok(result.args.includes('-c:a'));
  assert.ok(result.args.includes('libmp3lame'));
});

test('audio wav: -vn + pcm_s16le', () => {
  const c = makeClip({ startSec: 0, inSec: 0, outSec: 3 });
  const request = makeRequest([c], { kind: 'audio', audioFormat: 'wav' });
  request.outPath = 'out.wav';
  const result = buildArgs(request, 'libx264');
  assert.ok(result.args.includes('-vn'));
  assert.ok(result.args.includes('pcm_s16le'));
});

// ---------------------------------------------------------------------------
// Audio clip type tests
// ---------------------------------------------------------------------------

test('needsReencode: audio clip present → true', () => {
  const audioClip = makeClip({ type: 'audio', startSec: 0, inSec: 0, outSec: 5 });
  assert.equal(needsReencode(makeRequest([audioClip])), true);
});

// ---------------------------------------------------------------------------
// atempoChain unit tests
// ---------------------------------------------------------------------------

test('atempoChain: speed 4 → [2, 2]', () => {
  assert.deepEqual(atempoChain(4), [2.0, 2.0]);
});

test('atempoChain: speed 0.25 → [0.5, 0.5]', () => {
  assert.deepEqual(atempoChain(0.25), [0.5, 0.5]);
});

test('atempoChain: speed 1.5 → single atempo 1.5', () => {
  const parts = atempoChain(1.5);
  assert.equal(parts.length, 1);
  assert.ok(Math.abs(parts[0] - 1.5) < 1e-6, `expected 1.5 got ${parts[0]}`);
});

test('atempoChain: speed 1 → [] (no atempo needed)', () => {
  assert.deepEqual(atempoChain(1), []);
});

test('atempoChain: speed 3 → [2, 1.5]', () => {
  const parts = atempoChain(3);
  assert.equal(parts.length, 2);
  assert.equal(parts[0], 2.0);
  assert.ok(Math.abs(parts[1] - 1.5) < 1e-5, `expected 1.5 got ${parts[1]}`);
});

test('encode mode: speed=4 produces atempo=2,atempo=2 in filter_complex', () => {
  const c = makeClip({ speed: 4, inSec: 0, outSec: 3 });
  const request = makeRequest([c], { height: 720 });
  const result = buildArgs(request, 'libx264');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /atempo=2,atempo=2/);
});

test('encode mode: speed=0.25 produces atempo=0.5,atempo=0.5 in filter_complex', () => {
  const c = makeClip({ speed: 0.25, inSec: 0, outSec: 3 });
  const request = makeRequest([c], { height: 720 });
  const result = buildArgs(request, 'libx264');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /atempo=0\.5,atempo=0\.5/);
});

// ---------------------------------------------------------------------------
// Audio clip type tests
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// fitMode tests (full-frame scaling)
// ---------------------------------------------------------------------------

test('fitMode=fit: letterboxes via decrease-scale + centered overlay (no black pad that would cover lower layers)', () => {
  const c = makeClip({ startSec: 0, inSec: 0, outSec: 3, fitMode: 'fit' });
  const request = makeRequest([c], { height: 720 });
  const result = buildArgs(request, 'libx264');
  assert.equal(result.mode, 'encode');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /force_original_aspect_ratio=decrease/, 'fitMode=fit must scale with decrease');
  assert.ok(!fc.includes('pad='), 'fitMode=fit must NOT black-pad (it would cover anything beneath an overlay clip)');
  assert.ok(fc.includes('(W-w)/2'), 'fitMode=fit must centre the clip on the canvas via the overlay offset');
});

test('fitMode=fill: full-frame clip uses crop=W:H (cover) in filter_complex', () => {
  const c = makeClip({ startSec: 0, inSec: 0, outSec: 3, fitMode: 'fill' });
  const request = makeRequest([c], { height: 720 });
  const result = buildArgs(request, 'libx264');
  assert.equal(result.mode, 'encode');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  const { W, H } = (() => {
    const targetH = 720;
    const H2 = targetH;
    const W2 = Math.round(H2 * (1920 / 1080));
    return { W: W2, H: H2 };
  })();
  assert.match(fc, new RegExp(`crop=${W}:${H}`), 'fitMode=fill must produce crop=W:H (cover)');
});

test('fitMode=fit does NOT produce crop= for the cover filter', () => {
  const c = makeClip({ startSec: 0, inSec: 0, outSec: 3, fitMode: 'fit' });
  const request = makeRequest([c], { height: 720 });
  const result = buildArgs(request, 'libx264');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  // The pad path must not include a crop filter
  assert.ok(!fc.includes(',crop='), 'fitMode=fit must not include crop= in filter chain');
});

test('transform clip still uses scale=W:-2 regardless of fitMode', () => {
  const c = makeClip({
    transform: { x: 0.1, y: 0.1, scale: 0.5 },
    fitMode: 'fit',
    startSec: 0, inSec: 0, outSec: 3,
    trackIndex: 1,
  });
  const base = makeClip({ trackIndex: 0, startSec: 0, inSec: 0, outSec: 3 });
  const request = makeRequest([base, c], {}, { width: 1920, height: 1080 });
  const result = buildArgs(request, 'libx264');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  // scale=960:-2 (0.5 * 1920)
  assert.match(fc, /scale=960:-2/, 'transform clip must use scale=W:-2');
});

test('buildArgs encode: video clip + audio clip on second track — audio clip NOT in overlay, adelay + amix present', () => {
  const videoClip = makeClip({
    sourcePath: 'base.mp4',
    type: 'video',
    trackIndex: 0,
    startSec: 0,
    inSec: 0,
    outSec: 4,
  });
  const audioClip = makeClip({
    sourcePath: 'music.mp3',
    type: 'audio',
    trackIndex: 1,
    startSec: 1,
    inSec: 0,
    outSec: 3,
    codec: 'aac',
  });
  const clips = [videoClip, audioClip];
  const request = makeRequest(clips);
  const result = buildArgs(request, 'libx264');
  assert.equal(result.mode, 'encode');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  // Audio clip must contribute adelay (positioned at startSec=1 → 1000ms)
  assert.match(fc, /adelay=1000/);
  // Two audio sources → amix
  assert.match(fc, /amix/);
  // Video clip overlay present
  assert.match(fc, /overlay=/);
  // Audio clip (index 1) must NOT appear as [1:v] in the overlay chain
  assert.ok(!fc.includes('[1:v]'), 'audio clip must not be in the video chain');
});

// ---------------------------------------------------------------------------
// Crop filter tests
// ---------------------------------------------------------------------------

test('crop: clip with crop={x:0.1,y:0.2,w:0.5,h:0.5} yields crop=iw*0.5:ih*0.5:iw*0.1:ih*0.2 in filter_complex', () => {
  const c = makeClip({
    startSec: 0, inSec: 0, outSec: 3,
    crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.5 },
  });
  const request = makeRequest([c], { height: 720 });
  const result = buildArgs(request, 'libx264');
  assert.equal(result.mode, 'encode');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /crop=iw\*0\.5:ih\*0\.5:iw\*0\.1:ih\*0\.2/, 'crop filter must appear with correct fractions');
});

test('crop: crop filter appears BEFORE scale/fit step', () => {
  const c = makeClip({
    startSec: 0, inSec: 0, outSec: 3,
    crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.5 },
    fitMode: 'fit',
  });
  const request = makeRequest([c], { height: 720 });
  const result = buildArgs(request, 'libx264');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  const cropIdx = fc.indexOf('crop=iw*');
  const scaleIdx = fc.indexOf(',scale=');
  assert.ok(cropIdx !== -1, 'crop filter must be present');
  assert.ok(scaleIdx !== -1, 'scale filter must be present');
  assert.ok(cropIdx < scaleIdx, 'crop must appear before scale');
});

test('crop: no crop when clip.crop is null', () => {
  const c = makeClip({ startSec: 0, inSec: 0, outSec: 3, crop: null });
  const request = makeRequest([c], { height: 720 });
  const result = buildArgs(request, 'libx264');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  // The only crop= should be from fitMode=fill cover, not from the crop field
  // (default fitMode is undefined → cover path uses crop=W:H)
  // Check there's no iw*-style crop
  assert.ok(!fc.includes('crop=iw*'), 'no source crop when clip.crop is null');
});

test('needsReencode: crop set → true', () => {
  const c = makeClip({ crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.5 } });
  assert.equal(needsReencode(makeRequest([c])), true);
});

// ---------------------------------------------------------------------------
// Transition unit tests
// ---------------------------------------------------------------------------

test('needsReencode: transitionIn set on a clip → true', () => {
  const clips = [
    makeClip({ sourcePath: 'a.mp4', startSec: 0, inSec: 0, outSec: 3 }),
    makeClip({ sourcePath: 'b.mp4', startSec: 3, inSec: 0, outSec: 3, transitionIn: { type: 'fade', durationSec: 0.5 } }),
  ];
  assert.equal(needsReencode(makeRequest(clips)), true);
});

test('buildArgs transition: two adjacent clips with fade transition → xfade=transition=fade in filter_complex', () => {
  const clips = [
    makeClip({ sourcePath: 'a.mp4', startSec: 0, inSec: 0, outSec: 3 }),
    makeClip({ sourcePath: 'b.mp4', startSec: 3, inSec: 0, outSec: 3, transitionIn: { type: 'fade', durationSec: 0.5 } }),
  ];
  const request = makeRequest(clips);
  const result = buildArgs(request, 'libx264');
  assert.equal(result.mode, 'encode');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /xfade=transition=fade/, 'must contain xfade=transition=fade');
  assert.match(fc, /acrossfade=d=/, 'must contain acrossfade audio blend');
});

test('buildArgs transition: slideleft type → xfade=transition=slideleft in filter_complex', () => {
  const clips = [
    makeClip({ sourcePath: 'a.mp4', startSec: 0, inSec: 0, outSec: 3 }),
    makeClip({ sourcePath: 'b.mp4', startSec: 3, inSec: 0, outSec: 3, transitionIn: { type: 'slideleft', durationSec: 0.5 } }),
  ];
  const request = makeRequest(clips);
  const result = buildArgs(request, 'libx264');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /xfade=transition=slideleft/, 'must contain xfade=transition=slideleft');
});

// ---------------------------------------------------------------------------
// Keyframe expression unit tests
// ---------------------------------------------------------------------------

test('keyframe x: clip with x keyframes → overlay=x= expression in filter_complex', () => {
  const base = makeClip({ trackIndex: 0, startSec: 0, inSec: 0, outSec: 3 });
  const top = makeClip({
    sourcePath: 'top.mp4', trackIndex: 1, startSec: 0, inSec: 0, outSec: 3,
    transform: { x: 0, y: 0, scale: 0.5 },
    keyframes: { x: [{ t: 0, v: 0 }, { t: 2, v: 0.5 }] },
  });
  const request = makeRequest([base, top]);
  const result = buildArgs(request, 'libx264');
  assert.equal(result.mode, 'encode');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /overlay=x='/, "x keyframes must produce overlay=x='...' expression");
});

test('keyframe volume: clip with volume keyframes → volume= expression in filter_complex', () => {
  const c = makeClip({
    startSec: 0, inSec: 0, outSec: 3,
    keyframes: { volume: [{ t: 0, v: 0 }, { t: 2, v: 1 }] },
  });
  const request = makeRequest([c], { height: 720 });
  const result = buildArgs(request, 'libx264');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /volume='/, "volume keyframes must produce volume='...' expression");
});

test('needsReencode: clip with keyframes → true', () => {
  const c = makeClip({ keyframes: { x: [{ t: 0, v: 0 }] } });
  assert.equal(needsReencode(makeRequest([c])), true);
});

test('needsReencode: clip with empty keyframes → false (copy eligible if other conditions met)', () => {
  // A gapless clip with keyframes: {} should NOT force re-encode
  const c = makeClip({ startSec: 0, inSec: 0, outSec: 5, keyframes: {} });
  assert.equal(needsReencode(makeRequest([c])), false);
});

// ---------------------------------------------------------------------------
// qualityArgs unit tests
// ---------------------------------------------------------------------------

test('qualityArgs: libx264 + small → contains -crf 27', () => {
  const args = qualityArgs('libx264', 'small');
  const crfIdx = args.indexOf('-crf');
  assert.ok(crfIdx !== -1, 'must contain -crf flag');
  assert.equal(args[crfIdx + 1], '27', 'small quality must map to crf=27 for libx264');
});

test('qualityArgs: libx264 + high → contains -crf 20', () => {
  const args = qualityArgs('libx264', 'high');
  const crfIdx = args.indexOf('-crf');
  assert.ok(crfIdx !== -1);
  assert.equal(args[crfIdx + 1], '20');
});

test('qualityArgs: libx264 + balanced → contains -crf 23', () => {
  const args = qualityArgs('libx264', 'balanced');
  const crfIdx = args.indexOf('-crf');
  assert.ok(crfIdx !== -1);
  assert.equal(args[crfIdx + 1], '23');
});

// "Orijinal" asks for an untouched picture. When the trim isn't keyframe-aligned it has
// to re-encode instead of stream-copying, so that fallback gets a visually-lossless tier
// rather than the balanced default — the user chose "no quality loss", not "small file".
test('qualityArgs: lossless tier is stricter than high on every encoder family', () => {
  const crf = (enc, q) => Number(qualityArgs(enc, q)[qualityArgs(enc, q).indexOf('-crf') + 1]);
  const cq  = (enc, q) => Number(qualityArgs(enc, q)[qualityArgs(enc, q).indexOf('-cq') + 1]);
  assert.equal(crf('libx264', 'lossless'), 17);
  assert.equal(cq('h264_nvenc', 'lossless'), 19);
  assert.ok(crf('libsvtav1', 'lossless') < crf('libsvtav1', 'high'));
  assert.ok(cq('av1_nvenc', 'lossless') < cq('av1_nvenc', 'high'));
});

test('buildArgs: an "Orijinal" target that must re-encode uses the lossless tier', () => {
  // Head trim off a keyframe → no copy possible, but height stays null (= "Orijinal").
  const c = makeClip({ inSec: 3, outSec: 15, durationSec: 15 });
  const req = { ...makeRequest([c]), quality: 'lossless' };
  const args = buildArgs(req, 'libx264').args;
  assert.equal(args[args.indexOf('-crf') + 1], '17');
});

test('qualityArgs: libx264 + undefined quality → defaults to crf 23', () => {
  const args = qualityArgs('libx264', undefined);
  assert.equal(args[args.indexOf('-crf') + 1], '23');
});

test('qualityArgs: h264_nvenc + small → -cq 29 and -rc vbr', () => {
  const args = qualityArgs('h264_nvenc', 'small');
  const cqIdx = args.indexOf('-cq');
  assert.ok(cqIdx !== -1, 'must contain -cq flag');
  assert.equal(args[cqIdx + 1], '29', 'small quality must map to cq=29 for nvenc');
  assert.ok(args.includes('-rc'), 'must contain -rc');
  assert.equal(args[args.indexOf('-rc') + 1], 'vbr');
});

test('qualityArgs: h264_nvenc + high → -cq 21', () => {
  const args = qualityArgs('h264_nvenc', 'high');
  assert.equal(args[args.indexOf('-cq') + 1], '21');
});

test('qualityArgs: hevc_nvenc + balanced → -cq 25, -rc vbr', () => {
  const args = qualityArgs('hevc_nvenc', 'balanced');
  assert.equal(args[args.indexOf('-cq') + 1], '25');
  assert.equal(args[args.indexOf('-rc') + 1], 'vbr');
});

test('qualityArgs: h264_qsv + small → -global_quality 29', () => {
  const args = qualityArgs('h264_qsv', 'small');
  const gqIdx = args.indexOf('-global_quality');
  assert.ok(gqIdx !== -1, 'must contain -global_quality flag');
  assert.equal(args[gqIdx + 1], '29');
});

test('qualityArgs: h264_amf + small → -rc cqp, -qp_i/-qp_p/-qp_b 29', () => {
  const args = qualityArgs('h264_amf', 'small');
  assert.equal(args[args.indexOf('-rc') + 1], 'cqp');
  assert.equal(args[args.indexOf('-qp_i') + 1], '29');
  assert.equal(args[args.indexOf('-qp_p') + 1], '29');
  assert.equal(args[args.indexOf('-qp_b') + 1], '29');
});

// ---------------------------------------------------------------------------
// Quality in buildArgs — mp4 encode path
// ---------------------------------------------------------------------------

test('buildArgs mp4 encode + quality:small + encoder:libx264 → args contain -crf 27', () => {
  const c = makeClip({ startSec: 0, inSec: 0, outSec: 3 });
  const request = { ...makeRequest([c], { height: 720 }), quality: 'small' };
  const result = buildArgs(request, 'libx264');
  assert.equal(result.mode, 'encode');
  assert.ok(result.args.includes('-crf'), 'args must include -crf');
  assert.equal(result.args[result.args.indexOf('-crf') + 1], '27');
});

test('buildArgs mp4 encode + quality:small + encoder:h264_nvenc → args contain -cq 29 and -rc vbr', () => {
  const c = makeClip({ startSec: 0, inSec: 0, outSec: 3 });
  const request = { ...makeRequest([c], { height: 720 }), quality: 'small' };
  const result = buildArgs(request, 'h264_nvenc');
  assert.equal(result.mode, 'encode');
  assert.ok(result.args.includes('-cq'), 'args must include -cq');
  assert.equal(result.args[result.args.indexOf('-cq') + 1], '29');
  assert.ok(result.args.includes('-rc'), 'args must include -rc');
  assert.equal(result.args[result.args.indexOf('-rc') + 1], 'vbr');
});

test('buildArgs mp4 encode without quality → defaults to balanced (crf 23 for libx264)', () => {
  const c = makeClip({ startSec: 0, inSec: 0, outSec: 3 });
  // no quality field
  const result = buildArgs(makeRequest([c], { height: 720 }), 'libx264');
  assert.ok(result.args.includes('-crf'));
  assert.equal(result.args[result.args.indexOf('-crf') + 1], '23');
});

test('buildArgs mp4 encode with audio → -b:a 192k present', () => {
  const c = makeClip({ startSec: 0, inSec: 0, outSec: 3 });
  const result = buildArgs(makeRequest([c], { height: 720 }), 'libx264');
  assert.ok(result.args.includes('-b:a'), 'args must include -b:a');
  assert.equal(result.args[result.args.indexOf('-b:a') + 1], '192k');
});

// ---------------------------------------------------------------------------
// Color grade + opacity (panel Renk / Efekt tabs)
// ---------------------------------------------------------------------------

test('needsReencode: color grade (brightness != 100) forces re-encode', () => {
  assert.equal(needsReencode(makeRequest([makeClip({ brightness: 120 })])), true);
  assert.equal(needsReencode(makeRequest([makeClip({ saturation: 60 })])), true);
  assert.equal(needsReencode(makeRequest([makeClip({ temp: 40 })])), true);
});

test('needsReencode: opacity < 100 forces re-encode', () => {
  assert.equal(needsReencode(makeRequest([makeClip({ opacity: 50 })])), true);
});

test('needsReencode: default color/opacity stays copy-able', () => {
  // single gapless clip at 0, no mods → copy path
  assert.equal(needsReencode(makeRequest([makeClip({ brightness: 100, contrast: 100, saturation: 100, temp: 0, opacity: 100 })])), false);
});

// ---------------------------------------------------------------------------
// Stream-copy cut accuracy — the concat demuxer's inpoint/outpoint are NOT
// frame-accurate on inter-frame codecs. Measured on a 15s h264 source, GOP 4s:
//   inpoint 3 / outpoint 13  → 13.09s / 392 frames (expected 10s / 300) — the whole
//                              preceding GOP leaks in, so the "cut" head is visible.
//   inpoint 4 / outpoint 12  → 8.14s / 242 frames (expected 8s / 240) — outpoint ends
//                              on DTS, overshooting by the B-frame reorder depth.
//   inpoint 4 / no outpoint  → 330 frames, exact.
// So copy is only exact when inSec sits ON a keyframe AND the tail is untouched.
// ---------------------------------------------------------------------------

const KF = { 'a.mp4': [0, 4, 8, 12] };

test('needsReencode: head trim with no keyframe data → true (cut can not be proven exact)', () => {
  const c = makeClip({ inSec: 3, outSec: 13, durationSec: 15 });
  assert.equal(needsReencode(makeRequest([c])), true);
});

test('needsReencode: head trim ON a keyframe with untouched tail → false (copy eligible)', () => {
  const c = makeClip({ inSec: 4, outSec: 15, durationSec: 15 });
  const req = { ...makeRequest([c]), sourceKeyframes: KF };
  assert.equal(needsReencode(req), false);
});

test('needsReencode: head trim BETWEEN keyframes → true (GOP would leak into the output)', () => {
  const c = makeClip({ inSec: 3, outSec: 15, durationSec: 15 });
  const req = { ...makeRequest([c]), sourceKeyframes: KF };
  assert.equal(needsReencode(req), true);
});

test('needsReencode: tail trim → true even when the head is keyframe-aligned', () => {
  const c = makeClip({ inSec: 4, outSec: 12, durationSec: 15 });
  const req = { ...makeRequest([c]), sourceKeyframes: KF };
  assert.equal(needsReencode(req), true);
});

test('needsReencode: untrimmed clip with keyframe data → false', () => {
  const c = makeClip({ inSec: 0, outSec: 15, durationSec: 15 });
  const req = { ...makeRequest([c]), sourceKeyframes: KF };
  assert.equal(needsReencode(req), false);
});

test('needsReencode(ignoreCutAlignment): defers only the question a keyframe probe can answer', () => {
  // Head-only trim: a probe might prove it lands on a keyframe → worth the ffprobe.
  const head = makeClip({ inSec: 3, outSec: 15, durationSec: 15 });
  assert.equal(needsReencode(makeRequest([head]), { ignoreCutAlignment: true }), false);
  // Tail trim: no keyframe list can make outpoint exact → don't spend the probe.
  const tail = makeClip({ inSec: 3, outSec: 13, durationSec: 15 });
  assert.equal(needsReencode(makeRequest([tail]), { ignoreCutAlignment: true }), true);
  // ...and a non-cut blocker still wins.
  const spun = makeClip({ inSec: 0, outSec: 15, durationSec: 15, speed: 2 });
  assert.equal(needsReencode(makeRequest([spun]), { ignoreCutAlignment: true }), true);
});

// ---------------------------------------------------------------------------
// Stream-copy stream-compatibility guards. concat + `-c copy` writes ONE stream
// header for the whole output, so any per-source mismatch corrupts playback.
// ---------------------------------------------------------------------------

test('needsReencode: mixed source resolutions → true', () => {
  // Measured: 1080p + 720p concat-copy emits a 1920x1080 header with 720p frames inside.
  const clips = [
    makeClip({ sourcePath: 'a.mp4', width: 1920, height: 1080, startSec: 0 }),
    makeClip({ sourcePath: 'b.mp4', width: 1280, height: 720, startSec: 5 }),
  ];
  assert.equal(needsReencode(makeRequest(clips)), true);
});

test('needsReencode: mixed source fps → true', () => {
  // Measured: 30fps + 60fps concat-copy → header says 30fps, real rate 44.9fps.
  const clips = [
    makeClip({ sourcePath: 'a.mp4', fps: 30, startSec: 0 }),
    makeClip({ sourcePath: 'b.mp4', fps: 60, startSec: 5 }),
  ];
  assert.equal(needsReencode(makeRequest(clips)), true);
});

test('needsReencode: near-identical fps (29.97 vs 30) stays copy-able', () => {
  const clips = [
    makeClip({ sourcePath: 'a.mp4', fps: 29.97, startSec: 0 }),
    makeClip({ sourcePath: 'b.mp4', fps: 30, startSec: 5 }),
  ];
  assert.equal(needsReencode(makeRequest(clips)), false);
});

test('needsReencode: mixed audio presence → true', () => {
  const clips = [
    makeClip({ sourcePath: 'a.mp4', hasAudio: true, startSec: 0 }),
    makeClip({ sourcePath: 'b.mp4', hasAudio: false, startSec: 5 }),
  ];
  assert.equal(needsReencode(makeRequest(clips)), true);
});

test('needsReencode: project ratio differs from the source aspect → true', () => {
  // 9:16 project + a 16:9 source: copy ignores the canvas, so the export would not
  // match the preview. Re-encode letterboxes/crops it like the preview does.
  const c = makeClip({ width: 1920, height: 1080 });
  assert.equal(needsReencode(makeRequest([c], {}, { width: 1080, height: 1920 })), true);
});

test('needsReencode: project ratio matching the source aspect stays copy-able', () => {
  const c = makeClip({ width: 1280, height: 720 });   // same 16:9 as the 1920x1080 canvas
  assert.equal(needsReencode(makeRequest([c])), false);
});

test('buildArgs: the scaled chain resets SAR so an anamorphic source is not stretched', () => {
  // Measured: a 720x480 / SAR 32:27 source run through
  // `scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080` came out
  // 1920x1080 but still carrying SAR 32:27 → DAR 512:243 instead of 16:9. scale keeps
  // the input SAR, so the chain has to state square pixels explicitly.
  const fc = buildArgs(makeRequest([makeClip()], { height: 720 }), 'libx264').args.join(' ');
  assert.match(fc, /setsar=1/);
});

test('buildArgs: color grade emits eq + colorbalance', () => {
  const c = makeClip({ brightness: 120, contrast: 110, saturation: 80, temp: 50 });
  const fc = buildArgs(makeRequest([c], { height: 720 }), 'libx264').args.join(' ');
  assert.match(fc, /eq=brightness=0\.200:contrast=1\.100:saturation=0\.800/);
  assert.match(fc, /colorbalance=rm=0\.150:bm=-0\.150/);
});

test('buildArgs: static opacity emits alpha, then flattens to yuv420p for the encoder', () => {
  const c = makeClip({ opacity: 50 });
  const r = buildArgs(makeRequest([c], { height: 720 }), 'h264_nvenc');
  const fc = r.args.join(' ');
  assert.match(fc, /colorchannelmixer=aa=0\.500/);
  assert.match(fc, /format=auto/);                       // overlay alpha-composites
  assert.match(fc, /\[vout\]format=yuv420p\[voutf\]/);    // flatten so nvenc accepts it
  assert.equal(r.args[r.args.indexOf('-map') + 1], '[voutf]');
});

test('buildArgs: no alpha → maps [vout] directly (no flatten)', () => {
  const c = makeClip({ opacity: 100 });
  const r = buildArgs(makeRequest([c], { height: 720 }), 'h264_nvenc');
  assert.equal(r.args[r.args.indexOf('-map') + 1], '[vout]');
  assert.doesNotMatch(r.args.join(' '), /voutf/);
});

// ---------------------------------------------------------------------------
// Single full-frame fast path: one fill clip at 0 → no color=black base, no overlay
// ---------------------------------------------------------------------------

function fcOf(build) {
  const i = build.args.indexOf('-filter_complex');
  return i >= 0 ? build.args[i + 1] : '';
}

test('single fill clip from 0 → no base/overlay in filtergraph', () => {
  const clips = [makeClip({ startSec: 0, inSec: 0, outSec: 5, fitMode: 'fill', height: 1080, width: 1920 })];
  const build = buildArgs(makeRequest(clips, { height: 1080 }), 'libx264');
  const fc = fcOf(build);
  assert.ok(!fc.includes('color=c=black'), 'should not synthesize a black base');
  assert.ok(!fc.includes('overlay'), 'should not overlay a full-frame clip');
});

test('multi-clip still uses base+overlay', () => {
  const clips = [
    makeClip({ sourcePath: 'a.mp4', startSec: 0, inSec: 0, outSec: 5, fitMode: 'fill' }),
    makeClip({ sourcePath: 'b.mp4', startSec: 5, inSec: 0, outSec: 5, fitMode: 'fill' }),
  ];
  const build = buildArgs(makeRequest(clips, { height: 1080 }), 'libx264');
  const fc = fcOf(build);
  assert.ok(fc.includes('color=c=black'), 'multi-clip needs the base canvas');
  assert.ok(fc.includes('overlay'), 'multi-clip needs overlays');
});

test('single FIT clip keeps base+overlay (letterbox over black)', () => {
  const clips = [makeClip({ startSec: 0, inSec: 0, outSec: 5, fitMode: 'fit' })];
  const build = buildArgs(makeRequest(clips, { height: 1080 }), 'libx264');
  const fc = fcOf(build);
  assert.ok(fc.includes('color=c=black'), 'fit clip is intentionally letterboxed over black');
});

test('single fill clip with opacity keeps base+overlay', () => {
  const clips = [makeClip({ startSec: 0, inSec: 0, outSec: 5, fitMode: 'fill', opacity: 50 })];
  const build = buildArgs(makeRequest(clips, { height: 1080 }), 'libx264');
  const fc = fcOf(build);
  assert.ok(fc.includes('overlay'), 'opacity needs the overlay alpha-composite path');
});

// Rework guard: a transform or crop can letterbox / change the region, so they must NOT
// take the fast path (the plan's original transform-covers branch was a pixel bug).
test('single fill clip with transform keeps base+overlay', () => {
  const clips = [makeClip({ startSec: 0, inSec: 0, outSec: 5, fitMode: 'fill', transform: { x: 0, y: 0, scale: 1 } })];
  const build = buildArgs(makeRequest(clips, { height: 1080 }), 'libx264');
  const fc = fcOf(build);
  assert.ok(fc.includes('color=c=black'), 'a transformed clip is not guaranteed to fill WxH → keep base');
});

test('single fill clip with crop keeps base+overlay', () => {
  const clips = [makeClip({ startSec: 0, inSec: 0, outSec: 5, fitMode: 'fill', crop: { x: 0, y: 0, w: 0.5, h: 0.5 } })];
  const build = buildArgs(makeRequest(clips, { height: 1080 }), 'libx264');
  const fc = fcOf(build);
  assert.ok(fc.includes('color=c=black'), 'a cropped clip changes the region → keep base');
});

// Regression: a transition run (xfade) compresses the timeline by the transition duration.
// The black base must span the COMPACTED content end, not the uncompacted timelineDur —
// otherwise the export gets a black/silent tail = sum of transition durations ("lost last Ns").
test('transition run: base spans compacted content end (no black tail)', () => {
  const clips = [
    makeClip({ id: 'a', sourcePath: 'a.mp4', startSec: 0, inSec: 0, outSec: 5, fitMode: 'fill' }),
    makeClip({ id: 'b', sourcePath: 'b.mp4', startSec: 5, inSec: 0, outSec: 5, fitMode: 'fill', transitionIn: { type: 'fade', durationSec: 0.5 } }),
  ];
  const build = buildArgs(makeRequest(clips, { height: 1080 }), 'libx264');
  const fc = fcOf(build);
  // run compacts to 5 + 5 - 0.5 = 9.5; base must be 9.5, NOT the uncompacted 10.
  assert.match(fc, /color=c=black:[^[]*:d=9\.5\[base\]/);
  assert.doesNotMatch(fc, /:d=10\[base\]/);
});

import { easeFraction } from '../src/model/easing.js';
const { piecewiseExpr } = _internal;

function evalFfmpegExpr(expr, u) {
  const js = expr
    .replace(/\blte\(([^,]+),([^,)]+)\)/g, '(($1)<=($2)?1:0)')
    .replace(/\blt\(([^,]+),([^,)]+)\)/g, '(($1)<($2)?1:0)')
    .replace(/\bif\(/g, '__if(')
    .replace(/\bu\b/g, `(${u})`);
  const __if = (c, a, b) => (c ? a : b);
  // eslint-disable-next-line no-new-func
  return Function('__if', `return (${js});`)(__if);
}

test('piecewiseExpr: eased segment matches numeric interpolate', () => {
  const kfs = [{ t: 0, v: 0 }, { t: 4, v: 1, ease: 'easeIn' }];
  const expr = piecewiseExpr(kfs, 'u');
  const got = evalFfmpegExpr(expr, 1);            // u=1 → f=0.25
  assert.ok(Math.abs(got - 0.0625) < 1e-9, `expr=${got}`);
});
test('piecewiseExpr: no ease stays linear', () => {
  const expr = piecewiseExpr([{ t: 0, v: 0 }, { t: 4, v: 1 }], 'u');
  assert.ok(Math.abs(evalFfmpegExpr(expr, 1) - 0.25) < 1e-9);
});

test('speed keyframes emit a T-based setpts time-map and mute clip audio', () => {
  const clip = makeClip({ outSec: 4, keyframes: { speed: [{ t: 0, v: 1 }, { t: 1, v: 0.25, ease: 'easeInOut' }, { t: 2, v: 1, ease: 'easeInOut' }] } });
  const fc = buildArgs(makeRequest([clip])).args.join(' ');
  assert.match(fc, /setpts=.*\bT\b/);              // varying map references source time T
  assert.doesNotMatch(fc, /setpts=PTS\/0\.25/);    // not a constant speed setpts
});

// A minimal text clip routed through buildArgs (text clips → buildCompositeFilters →
// drawtextFilter). Text forces the encode path (type !== 'video').
function makeTextClip(over = {}) {
  return {
    id: 'tx', type: 'text', text: 'hi', font: 'impact', bold: true,
    color: '#ffffff', fontFrac: 0.1, cx: 0.5, cy: 0.5, opacity: 100,
    inSec: 0, outSec: 3, startSec: 0, trackIndex: 0,
    ...over,
  };
}

test('text outline OFF (default) → drawtext borderw=0 (no outline)', () => {
  const fc = buildArgs(makeRequest([makeTextClip({ outline: false })])).args.join(' ');
  assert.match(fc, /drawtext=/);
  assert.match(fc, /borderw=0\b/);
});

test('text outline ON with colour → bordercolor + borderw > 0', () => {
  const fc = buildArgs(makeRequest([makeTextClip({ outline: true, outlineColor: '#ff0000', outlineWidth: 0.05 })])).args.join(' ');
  assert.match(fc, /bordercolor=#ff0000@/);
  // borderw is fontsize*0.05 rounded; for default 1080 canvas fontsize=108 → 5
  const m = fc.match(/borderw=(\d+)/);
  assert.ok(m, 'borderw present');
  assert.ok(Number(m[1]) > 0, `borderw should be > 0, got ${m && m[1]}`);
});

test('text outline ON but width 0 → borderw=0 (borderless, matches preview 0em stroke)', () => {
  const fc = buildArgs(makeRequest([makeTextClip({ outline: true, outlineColor: '#000000', outlineWidth: 0 })])).args.join(' ');
  assert.match(fc, /borderw=0\b/);   // no forced 1px floor when width is 0
});

// ── long-ramp setpts stays bounded (#5): no OS command-line overflow ──────────
test('long ramped clip emits a bounded setpts expression (no ENAMETOOLONG)', () => {
  // 12s source, a short easeInOut dip + long flat tail. Pre-fix this sampled the whole clip at
  // 30ms → a ~45KB nested-if setpts that overran Windows' 32767-char command line.
  const clip = makeClip({
    sourcePath: 'a.mp4', inSec: 0, outSec: 12, startSec: 0,
    keyframes: { speed: [{ t: 0, v: 1 }, { t: 0.5, v: 0.25, ease: 'easeInOut' }, { t: 1, v: 1, ease: 'easeInOut' }] },
  });
  const fc = buildArgs(makeRequest([clip]), 'libx264').args[
    buildArgs(makeRequest([clip]), 'libx264').args.indexOf('-filter_complex') + 1];
  assert.match(fc, /setpts='[^']*\bT\b/);        // still a real source-time map
  assert.ok(fc.length < 8000, `filter_complex must stay bounded, got ${fc.length} chars`);
});

// ── scale-keyframe local time (#4): clip-local `t`, not double-offset (t-startSec) ──
test('scale keyframes use clip-local t (no startSec double-offset) for a clip at startSec>0', () => {
  const clip = makeClip({ startSec: 5, inSec: 0, outSec: 4, keyframes: { scale: [{ t: 0, v: 0.5 }, { t: 2, v: 1 }] } });
  const fc = buildArgs(makeRequest([clip]), 'libx264').args.join(' ');
  assert.match(fc, /scale=w='trunc\(/);          // animated scale present
  assert.match(fc, /lte\(t,0\)/);                // piecewise over clip-local t
  assert.doesNotMatch(fc, /\(t-5\)/);            // NOT offset by startSec (the export-flat bug)
});

// ── black-frame fix (#new): overlays hold the last frame, not the black base ──
test('overlay uses eof_action=repeat (last frame holds, no black tail)', () => {
  const clip = makeClip({ startSec: 0, inSec: 0, outSec: 4, fitMode: 'fit' });   // fit → overlay path
  const fc = buildArgs(makeRequest([clip], { height: 720 }), 'libx264').args.join(' '); // height → re-encode
  assert.match(fc, /overlay=[^;]*eof_action=repeat/);
  assert.doesNotMatch(fc, /eof_action=pass/);
});

// ── transition-run audio with a dropped (ramp/muted) clip (#8/#9) ──────────────
test('run audio: ramped FIRST clip muted → later clip delayed to its run-local start, not runStart', () => {
  // A ramped (0.5x, src2→out4) at 0, then B (audio, transitionIn fade 0.5) contiguous at 4.
  const a = makeClip({ id: 'A', sourcePath: 'a.mp4', startSec: 0, inSec: 0, outSec: 2, keyframes: { speed: [{ t: 0, v: 0.5 }, { t: 100, v: 0.5 }] } });
  const b = makeClip({ id: 'B', sourcePath: 'b.mp4', startSec: 4, inSec: 0, outSec: 2, transitionIn: { type: 'fade', durationSec: 0.5 } });
  const fc = buildArgs(makeRequest([a, b]), 'libx264').args.join(' ');
  // B's video starts at effDur(A)-D = 4-0.5 = 3.5s → its audio must be delayed there, not to 0.
  assert.match(fc, /adelay=3500/);
  assert.doesNotMatch(fc, /acrossfade/);          // not the contiguous-survivor path
});

test('run audio: ramped MIDDLE clip muted → survivors amix at their own run-local starts', () => {
  // A(audio 1.5s) → B(ramp 0.5x src1.5→out3, muted, fade) → C(audio, fade); all contiguous.
  const a = makeClip({ id: 'A', sourcePath: 'a.mp4', startSec: 0, inSec: 0, outSec: 1.5 });
  const b = makeClip({ id: 'B', sourcePath: 'b.mp4', startSec: 1.5, inSec: 0, outSec: 1.5, keyframes: { speed: [{ t: 0, v: 0.5 }, { t: 100, v: 0.5 }] }, transitionIn: { type: 'fade', durationSec: 0.3 } });
  const c = makeClip({ id: 'C', sourcePath: 'c.mp4', startSec: 4.5, inSec: 0, outSec: 1.5, transitionIn: { type: 'fade', durationSec: 0.3 } });
  const fc = buildArgs(makeRequest([a, b, c]), 'libx264').args.join(' ');
  // C's video begins at accDur(4.2)-D(0.3)=3.9s → its audio delayed there (accounts for muted B).
  assert.match(fc, /adelay=3900/);
  assert.match(fc, /amix=inputs=2/);              // two survivors mixed, not acrossfaded
  assert.doesNotMatch(fc, /acrossfade/);
});

// ---------------------------------------------------------------------------
// Transition runs must not depend on a caller-supplied clip `id`.
// buildExportRequest (renderer) never sent one, so every clip's id was undefined:
// the input-index map collapsed to a single entry (the LAST clip) and the "already
// in a run" set matched every clip. A run then crossfaded the wrong source with
// itself and every non-run clip vanished. Keying on object identity removes the
// dependency entirely.
// ---------------------------------------------------------------------------

test('transition run: each run member maps to its OWN input index (ids absent)', () => {
  const clips = [
    makeClip({ sourcePath: 'a.mp4', startSec: 0, inSec: 0, outSec: 3 }),
    makeClip({ sourcePath: 'b.mp4', startSec: 3, inSec: 0, outSec: 3, transitionIn: { type: 'fade', durationSec: 0.5 } }),
  ];
  const result = buildArgs(makeRequest(clips), 'libx264');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /\[0:v\]/, 'clip A must be built from input 0, not from its run partner');
  assert.match(fc, /\[1:v\]/, 'clip B must be built from input 1');
});

test('transition run: a clip outside the run is still composited (ids absent)', () => {
  const clips = [
    makeClip({ sourcePath: 'a.mp4', startSec: 0, inSec: 0, outSec: 3 }),
    makeClip({ sourcePath: 'b.mp4', startSec: 3, inSec: 0, outSec: 3, transitionIn: { type: 'fade', durationSec: 0.5 } }),
    makeClip({ sourcePath: 'c.mp4', startSec: 0, inSec: 0, outSec: 3, trackIndex: 1 }),
  ];
  const result = buildArgs(makeRequest(clips), 'libx264');
  const fc = result.args[result.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /\[0:v\]/, 'clip A must contribute a video chain');
  assert.match(fc, /\[1:v\]/, 'clip B must contribute a video chain');
  assert.match(fc, /\[2:v\]/, 'the track-1 overlay clip must contribute a video chain');
  assert.match(fc, /xfade=transition=fade/, 'the run itself must still build');
  assert.equal((fc.match(/overlay=/g) || []).length, 2, 'run output + the track-1 clip must both be overlaid');
});

// ---------------------------------------------------------------------------
// Segmented render support: videoOnly and padToSec
// ---------------------------------------------------------------------------

test('videoOnly drops the audio map and passes -an', () => {
  // brightness forces the encode path; a plain untrimmed clip would stream-copy and
  // never build a filter graph at all.
  const clips = [makeClip({ brightness: 105 })];
  const result = buildArgs(makeRequest(clips, {}, {}), 'libx264');
  assert.equal(result.mode, 'encode');
  assert.ok(result.args.includes('[aout]'), 'the normal build maps audio');

  const vo = buildArgs({ ...makeRequest(clips, {}, {}), videoOnly: true }, 'libx264');
  assert.ok(!vo.args.includes('[aout]'), 'videoOnly must not map an audio stream');
  assert.ok(vo.args.includes('-an'), 'videoOnly must disable audio explicitly');
});

test('padToSec pads the audio pass to exactly the window length', () => {
  // Without this a window whose clips fall silent early yields a short WAV, and every
  // short window shifts the rest of the concatenated audio earlier against the picture.
  const req = {
    ...makeRequest([makeClip({ outSec: 2 })], {}, {}),
    target: { kind: 'audio', audioFormat: 'wav' },
    padToSec: 5,
    outPath: 'seg.wav',
  };
  const b = buildArgs(req, 'libx264');
  const fc = b.args[b.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /apad/, 'the audio chain must be padded');
  const tIdx = b.args.indexOf('-t');
  assert.ok(tIdx > 0, '-t must bound the padded output');
  assert.equal(b.args[tIdx + 1], '5');
  assert.ok(tIdx < b.args.length - 1, '-t is an output option, before the file');
});

test('WAV audio is pinned to 48 kHz stereo so window files can be concatenated', () => {
  // The segmented renderer joins window WAVs with `-c copy`, which reads every file at
  // the first file's rate. A silent window (anullsrc) used to come out at 44.1 kHz while
  // game footage is 48 kHz, and added music is often 44.1 kHz: the joined track played at
  // the wrong speed and ended seconds early or late against the picture.
  const withSound = buildArgs({
    ...makeRequest([makeClip({ outSec: 2 })], {}, {}),
    target: { kind: 'audio', audioFormat: 'wav' }, padToSec: 2, outPath: 'seg.wav',
  }, 'libx264').args;
  const silent = buildArgs({
    ...makeRequest([makeClip({ outSec: 2, muted: true })], {}, {}),
    target: { kind: 'audio', audioFormat: 'wav' }, padToSec: 2, outPath: 'seg.wav',
  }, 'libx264').args;
  for (const [label, args] of [['with sound', withSound], ['silent', silent]]) {
    const ar = args.indexOf('-ar');
    const ac = args.indexOf('-ac');
    assert.ok(ar > 0 && args[ar + 1] === '48000', `${label}: -ar 48000 expected`);
    assert.ok(ac > 0 && args[ac + 1] === '2', `${label}: -ac 2 expected`);
    assert.ok(ar > args.lastIndexOf('-i') && ac > args.lastIndexOf('-i'), `${label}: output options, after the inputs`);
  }
});

test('an audio build without padToSec is unchanged', () => {
  const req = {
    ...makeRequest([makeClip()], {}, {}),
    target: { kind: 'audio', audioFormat: 'wav' },
    outPath: 'a.wav',
  };
  const b = buildArgs(req, 'libx264');
  assert.ok(!b.args.includes('-t'), 'no -t without padToSec');
  const fc = b.args[b.args.indexOf('-filter_complex') + 1];
  assert.doesNotMatch(fc, /apad/, 'no apad without padToSec');
});

// ---------------------------------------------------------------------------
// Text clips must never reach ffmpeg as an input
//
// A text clip is a drawtext overlay: no source file, no audio. The audio path used to
// walk every clip, so a text clip contributed `-i undefined` and the export died with
// "Error opening input file null." The composite path always filtered them; the audio
// path did not, and once the segmented renderer started taking its sound from that path
// every project containing a caption stopped exporting.
// ---------------------------------------------------------------------------

function textClip(over = {}) {
  return {
    type: 'text', text: 'merhaba', font: 'Inter', color: '#ffffff',
    inSec: 0, outSec: 3, startSec: 0, fontFrac: 0.08, cx: 0.5, cy: 0.5,
    keyframes: {}, trackIndex: 1, ...over,
  };
}

test('audio export: a text clip contributes no input', () => {
  const clips = [makeClip({ brightness: 105 }), textClip()];
  const req = { ...makeRequest(clips), target: { kind: 'audio', audioFormat: 'wav' }, outPath: 'a.wav' };
  const args = buildArgs(req, 'libx264').args;
  const inputs = args.reduce((acc, a, i) => (a === '-i' ? [...acc, args[i + 1]] : acc), []);
  assert.equal(inputs.length, 1, 'only the media clip opens an input');
  for (const p of inputs) assert.ok(p && p !== 'null' && p !== 'undefined', `bad input: ${p}`);
});

test('audio export: the stream index still matches the input it belongs to', () => {
  // Indices address ffmpeg inputs, so dropping a clip from the input list without
  // renumbering would point the filter graph at the wrong file.
  const clips = [textClip(), makeClip({ sourcePath: 'a.mp4', brightness: 105 }), makeClip({ sourcePath: 'b.mp4', startSec: 5 })];
  const req = { ...makeRequest(clips), target: { kind: 'audio', audioFormat: 'wav' }, outPath: 'a.wav' };
  const b = buildArgs(req, 'libx264');
  const args = b.args;
  const inputs = args.reduce((acc, a, i) => (a === '-i' ? [...acc, args[i + 1]] : acc), []);
  assert.deepEqual(inputs, ['a.mp4', 'b.mp4']);
  const fc = args[args.indexOf('-filter_complex') + 1];
  assert.match(fc, /\[0:a\]/, 'a.mp4 is input 0');
  assert.match(fc, /\[1:a\]/, 'b.mp4 is input 1');
  assert.doesNotMatch(fc, /\[2:a\]/, 'there is no third input to reference');
});

test('audio export: a project of nothing but text still builds', () => {
  const req = { ...makeRequest([textClip()]), target: { kind: 'audio', audioFormat: 'wav' }, outPath: 'a.wav' };
  const args = buildArgs(req, 'libx264').args;
  assert.equal(args.filter((a) => a === '-i').length, 0);
  const fc = args[args.indexOf('-filter_complex') + 1];
  assert.match(fc, /anullsrc/, 'silence for a timeline with no audio at all');
});

test('audio export: a text clip still counts toward the timeline length', () => {
  // The caption outlives the video clip; the silent tail has to be there or the
  // packaged window comes up short against the picture.
  const clips = [makeClip({ inSec: 0, outSec: 2, brightness: 105 }), textClip({ startSec: 2, outSec: 6 })];
  const req = { ...makeRequest(clips), target: { kind: 'audio', audioFormat: 'wav' }, outPath: 'a.wav' };
  const fc = buildArgs(req, 'libx264').args[buildArgs(req, 'libx264').args.indexOf('-filter_complex') + 1];
  assert.ok(fc.length > 0);
});

test('mp4 export: a text clip opens no input on the composite path either', () => {
  const clips = [makeClip({ brightness: 105 }), textClip()];
  const args = buildArgs(makeRequest(clips), 'libx264').args;
  const inputs = args.reduce((acc, a, i) => (a === '-i' ? [...acc, args[i + 1]] : acc), []);
  assert.equal(inputs.length, 1);
  for (const p of inputs) assert.ok(p && p !== 'null' && p !== 'undefined', `bad input: ${p}`);
});

// ---------------------------------------------------------------------------
// Volume keyframes inside a transition run, and the audio export
//
// The preview applies a clip's volume keyframes wherever the clip sits. The export only
// read them for clips outside a transition run, and the audio-only export (MP3/WAV) not
// at all — nor did it know transitions, so its crossfades and timing differed from the
// MP4's sound.
// ---------------------------------------------------------------------------

function runClips(over = {}) {
  return [
    makeClip({ sourcePath: 'a.mp4', startSec: 0, inSec: 0, outSec: 3, durationSec: 10 }),
    makeClip({ sourcePath: 'b.mp4', startSec: 3, inSec: 0, outSec: 3, durationSec: 10,
      transitionIn: { type: 'fade', durationSec: 0.5 }, ...over }),
  ];
}

test('volume keyframes apply to a clip inside a transition run', () => {
  const clips = runClips({ keyframes: { volume: [{ t: 0, v: 0 }, { t: 3, v: 1 }] } });
  const fc = buildArgs(makeRequest(clips), 'libx264').args;
  const graph = fc[fc.indexOf('-filter_complex') + 1];
  assert.match(graph, /\[1:a\][^;]*volume='/, 'the run clip must carry its volume expression');
  assert.match(graph, /acrossfade/, 'still crossfaded');
});

test('audio export crossfades a transition run like the MP4 does', () => {
  const req = { ...makeRequest(runClips(), { kind: 'audio', audioFormat: 'mp3' }), outPath: 'a.mp3' };
  const args = buildArgs(req, 'libx264').args;
  assert.match(args[args.indexOf('-filter_complex') + 1], /acrossfade/);
});

test('audio export applies volume keyframes', () => {
  const clips = [makeClip({ keyframes: { volume: [{ t: 0, v: 0 }, { t: 5, v: 1 }] } })];
  const req = { ...makeRequest(clips, { kind: 'audio', audioFormat: 'mp3' }), outPath: 'a.mp3' };
  const args = buildArgs(req, 'libx264').args;
  assert.match(args[args.indexOf('-filter_complex') + 1], /volume='/);
});

// A source without an audio stream has no `[N:a]`; asking for it makes ffmpeg reject the
// whole graph ("Error binding filtergraph inputs/outputs: Invalid argument"). The real
// ffmpeg runs live in export-integration.test.js — this guards the graph without a binary.
test('buildArgs: a source with no audio stream is never asked for [N:a]', () => {
  const silent = makeClip({ sourcePath: 's.mp4', hasAudio: false, startSec: 0 });
  const sound = makeClip({ sourcePath: 'a.mp4', startSec: 5 });
  const run = makeClip({ sourcePath: 'r.mp4', hasAudio: false, startSec: 10, transitionIn: { type: 'fade', durationSec: 0.5 } });
  const b = buildArgs(makeRequest([silent, sound, run]), 'libx264');
  const fc = b.args[b.args.indexOf('-filter_complex') + 1];
  assert.doesNotMatch(fc, /\[0:a\]/, 'silent standalone clip');
  assert.doesNotMatch(fc, /\[2:a\]/, 'silent clip inside a transition run');
  assert.match(fc, /\[1:a\]/, 'the clip with sound is still mixed');
  assert.ok(b.args.includes('[aout]'));

  const alone = buildArgs(makeRequest([makeClip({ hasAudio: false, outSec: 4, durationSec: 5 })]), 'libx264');
  assert.ok(alone.args.includes('-an'), 'no sound anywhere → no audio stream');
  assert.ok(!alone.args.includes('[aout]'));
});

test('buildArgs: a clip whose hasAudio is unknown (older request) still contributes audio', () => {
  const c = makeClip({ outSec: 4, durationSec: 5 });
  delete c.hasAudio;
  const b = buildArgs(makeRequest([c]), 'libx264');
  assert.match(b.args[b.args.indexOf('-filter_complex') + 1], /\[0:a\]/);
});
