import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planPackage, packageRelPath, repointProject, snapDownToKeyframe, snapDownToKeyframePair } from '../src/model/package-plan.js';

function clip(sourcePath, inSec, outSec, over = {}) {
  return {
    sourcePath, type: 'video', inSec, outSec, startSec: 0,
    speed: 1, volume: 1, muted: false, durationSec: 600,
    hasAudio: true, fps: 30, width: 1920, height: 1080, codec: 'h264', trackIndex: 0,
    ...over,
  };
}

test('one clip becomes one segment padded on both sides', () => {
  const c = clip('C:\\v\\a.mp4', 100, 110);
  const plan = planPackage([c], { padSec: 3 });
  assert.equal(plan.segments.length, 1);
  assert.deepEqual(
    { sourcePath: plan.segments[0].sourcePath, startSec: plan.segments[0].startSec, endSec: plan.segments[0].endSec },
    { sourcePath: 'C:\\v\\a.mp4', startSec: 97, endSec: 113 }
  );
});

test('padding is clamped to the source, never negative and never past the end', () => {
  const a = clip('C:\\v\\a.mp4', 1, 4, { durationSec: 5 });
  const plan = planPackage([a], { padSec: 10 });
  assert.equal(plan.segments[0].startSec, 0);
  assert.equal(plan.segments[0].endSec, 5);
});

test('overlapping padded ranges from one source merge into a single segment', () => {
  // Two clips 2s apart with 3s padding: their padded ranges touch, so one copy serves both.
  const a = clip('C:\\v\\a.mp4', 100, 105);
  const b = clip('C:\\v\\a.mp4', 107, 112);
  const plan = planPackage([a, b], { padSec: 3 });
  assert.equal(plan.segments.length, 1);
  assert.equal(plan.segments[0].startSec, 97);
  assert.equal(plan.segments[0].endSec, 115);
});

test('ranges far apart in the same source stay separate segments', () => {
  const a = clip('C:\\v\\a.mp4', 10, 15);
  const b = clip('C:\\v\\a.mp4', 500, 505);
  const plan = planPackage([a, b], { padSec: 3 });
  assert.equal(plan.segments.length, 2);
  assert.equal(plan.segments[0].startSec, 7);
  assert.equal(plan.segments[1].startSec, 497);
});

test('each clip is assigned to the segment that contains it', () => {
  const a = clip('C:\\v\\a.mp4', 10, 15);
  const b = clip('C:\\v\\a.mp4', 500, 505);
  const plan = planPackage([a, b], { padSec: 3 });
  const segA = plan.segments[plan.assign.get(a)];
  const segB = plan.segments[plan.assign.get(b)];
  assert.ok(segA.startSec <= a.inSec && segA.endSec >= a.outSec);
  assert.ok(segB.startSec <= b.inSec && segB.endSec >= b.outSec);
  assert.notEqual(plan.assign.get(a), plan.assign.get(b));
});

test('different sources never share a segment', () => {
  const a = clip('C:\\v\\a.mp4', 10, 15);
  const b = clip('C:\\v\\b.mp4', 10, 15);
  const plan = planPackage([a, b], { padSec: 3 });
  assert.equal(plan.segments.length, 2);
  assert.notEqual(plan.segments[0].sourcePath, plan.segments[1].sourcePath);
});

test('images and audio are copied whole rather than cut', () => {
  const img = clip('C:\\v\\kedi.webp', 0, 10, { type: 'image' });
  const music = clip('C:\\v\\muzik.mp3', 5, 60, { type: 'audio', durationSec: 200 });
  const plan = planPackage([img, music], { padSec: 3 });
  assert.equal(plan.whole.length, 2, 'both are whole-file copies');
  assert.equal(plan.segments.length, 0);
  assert.deepEqual(plan.whole.map((w) => w.sourcePath).sort(), ['C:\\v\\kedi.webp', 'C:\\v\\muzik.mp3']);
});

test('a text clip contributes no media at all', () => {
  const plan = planPackage([{ type: 'text', text: 'merhaba', inSec: 0, outSec: 3, startSec: 0 }], { padSec: 3 });
  assert.equal(plan.segments.length, 0);
  assert.equal(plan.whole.length, 0);
});

test('the same whole-copy source used twice is copied once', () => {
  const a = clip('C:\\v\\kedi.webp', 0, 5, { type: 'image' });
  const b = clip('C:\\v\\kedi.webp', 0, 8, { type: 'image' });
  const plan = planPackage([a, b], { padSec: 3 });
  assert.equal(plan.whole.length, 1);
  assert.equal(plan.assign.get(a), plan.assign.get(b));
});

test('a speed-ramped clip is packaged from its full trimmed span', () => {
  // effDur for a ramp comes out of a time map, but the SOURCE range it reads is still
  // inSec..outSec — that is what has to travel.
  const ramp = clip('C:\\v\\a.mp4', 20, 30, {
    keyframes: { speed: [{ t: 0, v: 1 }, { t: 100, v: 0.25 }] },
  });
  const plan = planPackage([ramp], { padSec: 2 });
  assert.equal(plan.segments[0].startSec, 18);
  assert.equal(plan.segments[0].endSec, 32);
});

test('planPackage does not mutate the clips it is given', () => {
  const c = clip('C:\\v\\a.mp4', 100, 110);
  planPackage([c], { padSec: 3 });
  assert.equal(c.inSec, 100);
  assert.equal(c.outSec, 110);
});

test('packageRelPath names segments in order and keeps the source extension', () => {
  assert.equal(packageRelPath(0, 'C:\\v\\a.mp4'), 'medya/seg-001.mp4');
  assert.equal(packageRelPath(9, 'C:\\v\\b.MOV'), 'medya/seg-010.mov');
  assert.equal(packageRelPath(0, 'C:\\v\\kedi.webp'), 'medya/seg-001.webp');
});

test('packageRelPath survives a source with no extension', () => {
  assert.equal(packageRelPath(0, 'C:\\v\\kayit'), 'medya/seg-001');
});

// ---------------------------------------------------------------------------
// repointProject — rewriting the project to read from the package
// ---------------------------------------------------------------------------

function proj(clips) {
  return { outputRatio: '16:9', selectedClipId: null, tracks: [{ id: 't1', hidden: false, muted: false, locked: false, clips }] };
}

test('a trimmed clip is repointed and rebased onto its segment file', () => {
  const c = clip('C:\\v\\a.mp4', 100, 110, { startSec: 4 });
  const plan = planPackage([c], { padSec: 3 });
  // The copy could not start at 97: it was snapped down to the keyframe at 95.
  const out = repointProject(proj([c]), plan, {
    segments: [{ relPath: 'medya/seg-001.mp4', actualStartSec: 95 }],
    whole: [],
  });
  const r = out.tracks[0].clips[0];
  assert.equal(r.sourcePath, 'medya/seg-001.mp4');
  assert.equal(r.inSec, 5, '100 in the source is 5 seconds into a file that begins at 95');
  assert.equal(r.outSec, 15);
  assert.equal(r.startSec, 4, 'the position on the timeline does not move');
});

test('the packaged clip knows its new source duration', () => {
  const c = clip('C:\\v\\a.mp4', 100, 110);
  const plan = planPackage([c], { padSec: 3 });
  const out = repointProject(proj([c]), plan, {
    segments: [{ relPath: 'medya/seg-001.mp4', actualStartSec: 95, durationSec: 18 }],
    whole: [],
  });
  assert.equal(out.tracks[0].clips[0].durationSec, 18);
});

test('two clips sharing one segment are both rebased onto it', () => {
  const a = clip('C:\\v\\a.mp4', 100, 105);
  const b = clip('C:\\v\\a.mp4', 107, 112, { startSec: 5 });
  const plan = planPackage([a, b], { padSec: 3 });
  const out = repointProject(proj([a, b]), plan, {
    segments: [{ relPath: 'medya/seg-001.mp4', actualStartSec: 96 }],
    whole: [],
  });
  const [ra, rb] = out.tracks[0].clips;
  assert.equal(ra.sourcePath, 'medya/seg-001.mp4');
  assert.equal(rb.sourcePath, 'medya/seg-001.mp4');
  assert.equal(ra.inSec, 4);
  assert.equal(rb.inSec, 11);
});

test('a whole-copy source keeps its timings and only changes path', () => {
  const img = clip('C:\\v\\kedi.webp', 0, 10, { type: 'image', startSec: 2 });
  const plan = planPackage([img], { padSec: 3 });
  const out = repointProject(proj([img]), plan, {
    segments: [],
    whole: [{ relPath: 'medya/seg-001.webp' }],
  });
  const r = out.tracks[0].clips[0];
  assert.equal(r.sourcePath, 'medya/seg-001.webp');
  assert.equal(r.inSec, 0);
  assert.equal(r.outSec, 10);
  assert.equal(r.startSec, 2);
});

test('a text clip passes through untouched', () => {
  const txt = { type: 'text', text: 'merhaba', inSec: 0, outSec: 3, startSec: 1, sourcePath: null };
  const plan = planPackage([txt], { padSec: 3 });
  const out = repointProject(proj([txt]), plan, { segments: [], whole: [] });
  assert.deepEqual(out.tracks[0].clips[0], txt);
});

test('repointProject leaves the original project alone', () => {
  const c = clip('C:\\v\\a.mp4', 100, 110);
  const p = proj([c]);
  const plan = planPackage([c], { padSec: 3 });
  repointProject(p, plan, { segments: [{ relPath: 'medya/seg-001.mp4', actualStartSec: 95 }], whole: [] });
  assert.equal(c.sourcePath, 'C:\\v\\a.mp4', 'packaging must not damage the open project');
  assert.equal(c.inSec, 100);
});

test('track flags and project settings survive packaging', () => {
  const c = clip('C:\\v\\a.mp4', 100, 110);
  const p = proj([c]);
  p.tracks[0].hidden = true;
  p.tracks[0].muted = true;
  p.outputRatio = '9:16';
  const plan = planPackage([c], { padSec: 3 });
  const out = repointProject(p, plan, { segments: [{ relPath: 'medya/seg-001.mp4', actualStartSec: 95 }], whole: [] });
  assert.equal(out.outputRatio, '9:16');
  assert.equal(out.tracks[0].hidden, true);
  assert.equal(out.tracks[0].muted, true);
});

// ---------------------------------------------------------------------------
// snapDownToKeyframe
// ---------------------------------------------------------------------------

test('snapDownToKeyframe picks the keyframe at or before the requested time', () => {
  const kf = [0, 4, 8, 12];
  assert.equal(snapDownToKeyframe(kf, 9), 8);
  assert.equal(snapDownToKeyframe(kf, 8), 8, 'a time already on a keyframe stays');
  assert.equal(snapDownToKeyframe(kf, 0), 0);
  assert.equal(snapDownToKeyframe(kf, 100), 12);
});

test('snapDownToKeyframe falls back to zero before the first keyframe', () => {
  assert.equal(snapDownToKeyframe([4, 8], 2), 0);
});

test('snapDownToKeyframe returns the time itself when nothing is known', () => {
  // probeKeyframes resolves [] on any failure; a cut we cannot prove is copied from
  // where it was asked for, and the packager falls back to a whole-file copy.
  assert.equal(snapDownToKeyframe([], 7), 7);
  assert.equal(snapDownToKeyframe(null, 7), 7);
});

// ---------------------------------------------------------------------------
// snapDownToKeyframePair
// ---------------------------------------------------------------------------

const pairs = [
  { pts: 0, dts: 0 },
  { pts: 4, dts: 3.9333 },
  { pts: 8, dts: 7.9333 },
  { pts: 12, dts: 11.9333 },
];

test('snapDownToKeyframePair picks by pts so no wanted footage is cut off', () => {
  // 9 falls after the keyframe at pts 8: starting there keeps everything from 9 on.
  assert.deepEqual(snapDownToKeyframePair(pairs, 9), { pts: 8, dts: 7.9333 });
  assert.deepEqual(snapDownToKeyframePair(pairs, 8), { pts: 8, dts: 7.9333 });
});

test('snapDownToKeyframePair returns the dts alongside, because that is the rebase point', () => {
  const p = snapDownToKeyframePair(pairs, 9);
  assert.notEqual(p.dts, p.pts, 'this source reorders; the two are not interchangeable');
  assert.equal(p.dts, 7.9333);
});

test('snapDownToKeyframePair falls back to the first keyframe before the grid starts', () => {
  assert.deepEqual(snapDownToKeyframePair([{ pts: 4, dts: 3.9 }], 2), { pts: 4, dts: 3.9 });
});

test('snapDownToKeyframePair returns null when the grid is unknown', () => {
  // probeKeyframes resolves [] on failure; the packager then copies the whole file.
  assert.equal(snapDownToKeyframePair([], 7), null);
  assert.equal(snapDownToKeyframePair(null, 7), null);
});
