import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSegments, windowRequest, windowAudioRequest, segmentConcatBuild, overallPercent } from '../ffmpeg/segment-plan.js';

/**
 * A plain video clip. `outSec - inSec` is its output length at speed 1, so
 * startSec + (outSec - inSec) is where it ends on the timeline.
 */
function clip(startSec, lenSec, over = {}) {
  return {
    sourcePath: 'a.mp4', type: 'video',
    inSec: 0, outSec: lenSec, startSec,
    speed: 1, volume: 1, muted: false,
    durationSec: 600, hasAudio: true, fps: 30,
    width: 1920, height: 1080, codec: 'h264', trackIndex: 0,
    ...over,
  };
}

/** Windows must tile [0, timelineEnd) exactly: no gap, no overlap, in order. */
function assertTiles(windows, endSec) {
  assert.ok(windows.length > 0, 'at least one window');
  assert.equal(windows[0].startSec, 0, 'first window starts at 0');
  assert.equal(windows[windows.length - 1].endSec, endSec, 'last window ends at the timeline end');
  for (let i = 1; i < windows.length; i++) {
    assert.equal(windows[i].startSec, windows[i - 1].endSec, `window ${i} must abut window ${i - 1}`);
  }
}

test('a single clip yields one window covering it', () => {
  const clips = [clip(0, 5)];
  const w = planSegments(clips, { maxClips: 4 });
  assert.equal(w.length, 1);
  assertTiles(w, 5);
  assert.deepEqual(w[0].clips, clips);
});

test('contiguous clips are split into windows of at most maxClips', () => {
  const clips = Array.from({ length: 12 }, (_, i) => clip(i * 2, 2));
  const w = planSegments(clips, { maxClips: 3 });
  assertTiles(w, 24);
  for (const win of w) {
    assert.ok(win.clips.length <= 3, `window has ${win.clips.length} clips, expected <= 3`);
    assert.ok(win.clips.length > 0, 'no empty window');
  }
  // every clip must appear in exactly one window
  const seen = w.flatMap((x) => x.clips);
  assert.equal(seen.length, clips.length);
  assert.equal(new Set(seen).size, clips.length);
});

test('windows never exceed maxWindowSec when clip boundaries allow it', () => {
  const clips = Array.from({ length: 20 }, (_, i) => clip(i * 3, 3));
  const w = planSegments(clips, { maxClips: 100, maxWindowSec: 10 });
  assertTiles(w, 60);
  for (const win of w) {
    assert.ok(win.endSec - win.startSec <= 12, `window ${win.startSec}-${win.endSec} too long`);
  }
});

test('a clip spanning a boundary keeps that boundary from being cut', () => {
  // Track 1 overlay covers 0..10; the track-0 cuts at 2,4,6,8 all fall inside it.
  const base = Array.from({ length: 5 }, (_, i) => clip(i * 2, 2));
  const overlay = clip(0, 10, { trackIndex: 1, sourcePath: 'b.mp4' });
  const w = planSegments([...base, overlay], { maxClips: 2 });
  assertTiles(w, 10);
  // No window may start or end strictly inside the overlay.
  for (const win of w) {
    for (const t of [win.startSec, win.endSec]) {
      assert.ok(!(t > 0 && t < 10), `cut at ${t} falls inside the overlay clip`);
    }
  }
  // Every window that exists must carry the overlay, since it covers everything.
  for (const win of w) assert.ok(win.clips.includes(overlay), 'overlay must be present in its windows');
});

test('a transition run is never split across windows', () => {
  const a = clip(0, 4);
  const b = clip(4, 4, { sourcePath: 'b.mp4', transitionIn: { type: 'fade', durationSec: 0.5 } });
  const c = clip(8, 4, { sourcePath: 'c.mp4', transitionIn: { type: 'fade', durationSec: 0.5 } });
  const d = clip(12, 4, { sourcePath: 'd.mp4' });
  const w = planSegments([a, b, c, d], { maxClips: 1 });
  assertTiles(w, 16);
  const runWindow = w.find((x) => x.clips.includes(a));
  assert.ok(runWindow.clips.includes(b), 'b joins a — they are xfaded together');
  assert.ok(runWindow.clips.includes(c), 'c joins the same run');
});

test('text clips do not count against maxClips (they open no input)', () => {
  const clips = [
    clip(0, 4), clip(4, 4, { sourcePath: 'b.mp4' }),
    clip(0, 8, { type: 'text', text: 'merhaba', sourcePath: null, trackIndex: 2 }),
  ];
  const w = planSegments(clips, { maxClips: 2 });
  assertTiles(w, 8);
  assert.equal(w.length, 1, 'two media clips fit one window; the text overlay must not force a split');
});

test('an unsplittable stretch wider than maxClips is emitted rather than dropped', () => {
  // Five clips stacked on five tracks, all covering 0..6: no valid interior cut exists.
  const clips = Array.from({ length: 5 }, (_, i) => clip(0, 6, { trackIndex: i, sourcePath: `t${i}.mp4` }));
  const w = planSegments(clips, { maxClips: 2 });
  assertTiles(w, 6);
  assert.equal(w.length, 1);
  assert.equal(w[0].clips.length, 5);
});

test('empty input yields no windows', () => {
  assert.deepEqual(planSegments([], { maxClips: 4 }), []);
});

// ---------------------------------------------------------------------------
// Window request / concat / progress helpers
// ---------------------------------------------------------------------------

test('windowRequest shifts clips so the window renders from zero', () => {
  const a = clip(10, 4);
  const b = clip(14, 4, { sourcePath: 'b.mp4' });
  const req = { clips: [a, b], output: { width: 1920, height: 1080 }, target: { kind: 'mp4' }, outPath: 'x.mp4' };
  const sub = windowRequest(req, { startSec: 10, endSec: 18, clips: [a, b] }, 'seg-000.mp4');
  assert.equal(sub.clips[0].startSec, 0);
  assert.equal(sub.clips[1].startSec, 4);
  assert.equal(sub.outPath, 'seg-000.mp4');
  assert.equal(sub.videoOnly, true, 'picture only — windowAudioRequest carries the sound');
  assert.equal(sub.forceEncode, true, 'a window is composited, never stream-copied');
});

test('windowRequest leaves the source clip objects untouched', () => {
  const a = clip(10, 4);
  const req = { clips: [a], output: {}, target: {}, outPath: 'x.mp4' };
  windowRequest(req, { startSec: 10, endSec: 14, clips: [a] }, 'seg.mp4');
  assert.equal(a.startSec, 10, 'planning must not mutate the project');
});

test('windowRequest carries the target and output settings through', () => {
  const a = clip(0, 4);
  const req = {
    clips: [a], output: { width: 1280, height: 720 },
    target: { kind: 'mp4', codec: 'h264', height: 720 }, quality: 'quality', outPath: 'x.mp4',
  };
  const sub = windowRequest(req, { startSec: 0, endSec: 4, clips: [a] }, 'seg.mp4');
  assert.deepEqual(sub.output, req.output);
  assert.deepEqual(sub.target, req.target);
  assert.equal(sub.quality, 'quality');
});

test('segmentConcatBuild lists the rendered windows in order', () => {
  const b = segmentConcatBuild(['C:\\tmp\\seg-000.mp4', 'C:\\tmp\\seg-001.mp4'], 'C:\\out\\video.mp4');
  assert.equal(b.mode, 'copy');
  assert.match(b.concatListContent, /seg-000\.mp4/);
  assert.match(b.concatListContent, /seg-001\.mp4/);
  assert.ok(
    b.concatListContent.indexOf('seg-000') < b.concatListContent.indexOf('seg-001'),
    'window order must be preserved'
  );
  assert.ok(b.args.includes('-c'), 'segments are copied, never re-encoded');
  assert.equal(b.args[b.args.length - 1], 'C:\\out\\video.mp4');
});

test('segmentConcatBuild escapes backslashes so Windows paths survive the list file', () => {
  // The concat demuxer treats a backslash as an escape, so an unescaped Windows path
  // silently becomes a different filename.
  const b = segmentConcatBuild(['C:\\tmp\\seg-000.mp4'], 'out.mp4');
  assert.match(b.concatListContent, /C:\\\\tmp\\\\seg-000\.mp4/);
});

test('overallPercent weights each window by its duration', () => {
  const windows = [
    { startSec: 0, endSec: 10, clips: [] },   // 10s
    { startSec: 10, endSec: 40, clips: [] },  // 30s
  ];
  assert.equal(overallPercent(windows, 0, 0), 0);
  assert.equal(overallPercent(windows, 0, 100), 25, 'the first window is a quarter of the work');
  assert.equal(overallPercent(windows, 1, 0), 25);
  assert.equal(overallPercent(windows, 1, 100), 100);
  assert.equal(overallPercent(windows, 1, 50), 63);
});

test('overallPercent never leaves the 0..100 range', () => {
  const windows = [{ startSec: 0, endSec: 5, clips: [] }];
  assert.equal(overallPercent(windows, 0, -20), 0);
  assert.equal(overallPercent(windows, 0, 400), 100);
});

test('windowAudioRequest asks for exactly one window of WAV audio', () => {
  const a = clip(10, 4);
  const req = { clips: [a], output: {}, target: { kind: 'mp4', codec: 'h264' }, outPath: 'x.mp4' };
  const sub = windowAudioRequest(req, { startSec: 10, endSec: 18, clips: [a] }, 'seg-000.wav');
  assert.equal(sub.clips[0].startSec, 0);
  assert.equal(sub.target.kind, 'audio');
  assert.equal(sub.target.audioFormat, 'wav', 'PCM concatenates without AAC priming gaps');
  assert.equal(sub.padToSec, 8, 'the window must produce its full length, silence included');
  assert.equal(sub.outPath, 'seg-000.wav');
});
