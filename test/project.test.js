import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClip, createTextClip, clipEnd, effectiveDuration } from '../src/model/clip.js';
import { serialize, deserialize } from '../src/model/project-io.js';
import {
  createProject, findClip, addClipToTrack, appendClip, removeClip, removeClips, moveClip, moveClips,
  resizeClip, splitClip, updateClip, selectClip, setSelection, orderedClipIds, addTrack, addTrackAt, removeEmptyTracks,
  activeClips, timelineEnd, duplicateClip, setOutputRatio, detachAudio
, selectionSpan
} from '../src/model/project.js';

const vprobe = { codec:'h264', width:1920, height:1080, fps:30, durationSec:10 };
const mk = (start = 0) => createClip(vprobe, 'C:\\v.mp4', { startSec: start });

test('createTextClip defaults + effectiveDuration is span (no speed)', () => {
  const tc = createTextClip({ text: 'GG', startSec: 2, durationSec: 4 });
  assert.equal(tc.type, 'text');
  assert.equal(tc.text, 'GG');
  assert.equal(tc.outSec - tc.inSec, 4);
  assert.equal(effectiveDuration(tc), 4);
  assert.equal(clipEnd(tc), 6);
});

test('text clip survives serialize → deserialize roundtrip', () => {
  let p = createProject();
  const tc = createTextClip({ text: "100% it's GG", color: '#ff0000', font: 'arial', cx: 0.3, cy: 0.9, fontFrac: 0.15 });
  p = addClipToTrack(p, 0, tc);
  const back = deserialize(serialize(p));
  const r = back.tracks[0].clips[0];
  assert.equal(r.type, 'text');
  assert.equal(r.text, "100% it's GG");
  assert.equal(r.color, '#ff0000');
  assert.equal(r.font, 'arial');
  assert.equal(r.cx, 0.3);
  assert.equal(r.fontFrac, 0.15);
});

test('text clip resizes freely past its default duration (no source cap)', () => {
  let p = createProject();
  const tc = createTextClip({ text: 'HI', startSec: 0, durationSec: 3 });
  p = addClipToTrack(p, 0, tc);
  p = resizeClip(p, tc.id, 'right', 9);     // extend to end at 9s (default was 3)
  const r = p.tracks[0].clips.find((c) => c.id === tc.id);
  assert.equal(effectiveDuration(r), 9);
});

test('setSelection sets ids + primary (last by default)', () => {
  let p = createProject();
  const a = mk(0), b = mk(10), c = mk(20);
  p = addClipToTrack(p, 0, a); p = addClipToTrack(p, 0, b); p = addClipToTrack(p, 0, c);
  p = setSelection(p, [a.id, b.id, c.id]);
  assert.deepEqual(p.selectedClipIds, [a.id, b.id, c.id]);
  assert.equal(p.selectedClipId, c.id);                 // primary = last
  p = setSelection(p, [a.id, b.id], a.id);
  assert.equal(p.selectedClipId, a.id);                 // explicit primary
});

test('orderedClipIds: track then startSec', () => {
  let p = createProject();
  const a = mk(0), b = mk(10);
  p = addClipToTrack(p, 0, b); p = addClipToTrack(p, 0, a);  // added out of order
  const order = orderedClipIds(p);
  assert.deepEqual(order, [a.id, b.id]);                 // sorted by startSec
});

test('moveClips: group slides together, stops at a non-selected obstacle', () => {
  let p = createProject();
  const a = mk(0), b = mk(10), x = mk(25);     // 10s clips: A 0-10, B 10-20, X 25-35
  p = addClipToTrack(p, 0, a); p = addClipToTrack(p, 0, b); p = addClipToTrack(p, 0, x);
  p = moveClips(p, [a.id, b.id], 100);          // wants +100; B hits X (gap 5) → clamp +5
  const at = (id) => p.tracks[0].clips.find((c) => c.id === id).startSec;
  assert.equal(at(a.id), 5);
  assert.equal(at(b.id), 15);
  assert.equal(at(x.id), 25);                   // obstacle untouched
});

test('moveClips: clamped to 0 going left, spacing preserved', () => {
  let p = createProject();
  const a = mk(20), b = mk(30);
  p = addClipToTrack(p, 0, a); p = addClipToTrack(p, 0, b);
  p = moveClips(p, [a.id, b.id], -100);         // clamp so A reaches 0
  const at = (id) => p.tracks[0].clips.find((c) => c.id === id).startSec;
  assert.equal(at(a.id), 0);
  assert.equal(at(b.id), 10);
});

test('moveClips: trackDelta shifts the group up a track (collision-free)', () => {
  let p = createProject();
  p = addTrack(p);                                  // 2 tracks
  const a = mk(0), b = mk(20);
  p = addClipToTrack(p, 0, a); p = addClipToTrack(p, 0, b);
  p = moveClips(p, [a.id, b.id], 0, 1);             // shift both to track 1
  assert.equal(p.tracks[0].clips.length, 0);
  assert.equal(p.tracks[1].clips.length, 2);
});

test('moveClips: trackDelta rejected when destination track is occupied', () => {
  let p = createProject();
  p = addTrack(p);
  const a = mk(0);                                  // track 0, 0-10
  const blocker = mk(0);                            // track 1, 0-10 (overlaps a's range)
  p = addClipToTrack(p, 0, a);
  p = addClipToTrack(p, 1, blocker);
  p = moveClips(p, [a.id], 0, 1);                   // would collide on track 1 → no vertical move
  assert.equal(p.tracks[0].clips.some((c) => c.id === a.id), true);
  assert.equal(p.tracks[1].clips.some((c) => c.id === a.id), false);
});

test('removeClips deletes several + clears their selection', () => {
  let p = createProject();
  const a = mk(0), b = mk(10), c = mk(20);
  p = addClipToTrack(p, 0, a); p = addClipToTrack(p, 0, b); p = addClipToTrack(p, 0, c);
  p = setSelection(p, [a.id, b.id, c.id]);
  p = removeClips(p, [a.id, c.id]);
  assert.equal(p.tracks[0].clips.length, 1);
  assert.equal(p.tracks[0].clips[0].id, b.id);
  assert.deepEqual(p.selectedClipIds, [b.id]);
});

test('createProject: one empty track, no selection', () => {
  const p = createProject();
  assert.equal(p.tracks.length, 1);
  assert.deepEqual(p.tracks[0].clips, []);
  assert.equal(p.selectedClipId, null);
});

test('createProject: outputRatio defaults to 16:9', () => {
  const p = createProject();
  assert.equal(p.outputRatio, '16:9');
});

test('setOutputRatio: returns new project with updated ratio', () => {
  const p = createProject();
  const p2 = setOutputRatio(p, '9:16');
  assert.equal(p2.outputRatio, '9:16');
  // original unchanged
  assert.equal(p.outputRatio, '16:9');
});

test('appendClip stacks clips end-to-end on track 0', () => {
  let p = createProject();
  p = appendClip(p, mk()); // 0-10
  p = appendClip(p, mk()); // 10-20
  assert.deepEqual(p.tracks[0].clips.map(c => c.startSec), [0, 10]);
});

test('addClipToTrack snaps a colliding clip to the next free slot', () => {
  let p = createProject();
  p = addClipToTrack(p, 0, createClip(vprobe, 'a.mp4', { startSec: 0 })); // 0-10
  p = addClipToTrack(p, 0, createClip(vprobe, 'b.mp4', { startSec: 5 })); // wants 5, snaps to 10
  const starts = p.tracks[0].clips.map(c => c.startSec).sort((a,b)=>a-b);
  assert.deepEqual(starts, [0, 10]);
});

test('findClip locates clip + track index', () => {
  let p = createProject();
  p = addTrack(p);
  const c = mk(0);
  p = addClipToTrack(p, 1, c);
  const f = findClip(p, c.id);
  assert.equal(f.trackIndex, 1);
});

test('moveClip to another track keeps position when free', () => {
  let p = createProject();
  const a = mk(0); p = addClipToTrack(p, 0, a);
  p = addTrack(p);
  p = moveClip(p, a.id, 1, 3);
  const f = findClip(p, a.id);
  assert.equal(f.trackIndex, 1);
  assert.equal(f.clip.startSec, 3);
});

test('moveClip within track snaps away from overlap', () => {
  let p = createProject();
  const a = createClip(vprobe, 'a.mp4', { startSec: 0 });  // 0-10
  const b = createClip(vprobe, 'b.mp4', { startSec: 10 }); // 10-20
  p = addClipToTrack(p, 0, a);
  p = addClipToTrack(p, 0, b);
  p = moveClip(p, b.id, 0, 2); // overlaps a -> snaps to 10
  assert.equal(findClip(p, b.id).clip.startSec, 10);
});

test('resizeClip right extends up to source durationSec (video cap)', () => {
  let p = createProject();
  const a = mk(0); p = addClipToTrack(p, 0, a);
  p = updateClip(p, a.id, { outSec: 4 });          // trimmed to 4s
  p = resizeClip(p, a.id, 'right', 9);             // new clipEnd 9 -> outSec 9
  assert.equal(findClip(p, a.id).clip.outSec, 9);
  p = resizeClip(p, a.id, 'right', 20);            // beyond durationSec 10 -> capped
  assert.equal(findClip(p, a.id).clip.outSec, 10);
});

test('resizeClip left moves inSec+startSec, keeps clipEnd fixed', () => {
  let p = createProject();
  const a = createClip(vprobe, 'a.mp4', { startSec: 5 }); // in0 out10 start5 end15
  p = addClipToTrack(p, 0, a);
  p = resizeClip(p, a.id, 'left', 8);
  const c = findClip(p, a.id).clip;
  assert.equal(c.startSec, 8);
  assert.equal(c.inSec, 3);
  assert.ok(Math.abs(clipEnd(c) - 15) < 1e-9);
});

test('splitClip divides a clip at a global time', () => {
  let p = createProject();
  const a = mk(0); p = addClipToTrack(p, 0, a); // 0-10
  p = splitClip(p, a.id, 4);
  const clips = p.tracks[0].clips.sort((x,y)=>x.startSec-y.startSec);
  assert.equal(clips.length, 2);
  assert.equal(clips[0].outSec, 4);
  assert.equal(clips[1].inSec, 4);
  assert.equal(clips[1].startSec, 4);
});

// ── Speed-ramp aware split/resize (#6/#7) ────────────────────────────────────
const RAMP = [{ t: 0, v: 0.5 }, { t: 1000, v: 0.5 }];   // constant 0.5x → output = 2× source

test('splitClip on a ramped clip cuts the SOURCE via the time-map (no overlap / zero-length)', () => {
  let p = createProject();
  const a = mk(0); p = addClipToTrack(p, 0, a);                 // src 0..10
  p = updateClip(p, a.id, { keyframes: { speed: RAMP } });       // 0.5x → clipEnd 20
  assert.ok(Math.abs(clipEnd(findClip(p, a.id).clip) - 20) < 1e-6);
  p = splitClip(p, a.id, 5);                                     // output-local 5 → source 2.5
  const clips = p.tracks[0].clips.slice().sort((x, y) => x.startSec - y.startSec);
  assert.equal(clips.length, 2);
  assert.ok(Math.abs(clips[0].outSec - 2.5) < 1e-2, `left.outSec ${clips[0].outSec}`);
  assert.ok(Math.abs(clips[1].inSec - 2.5) < 1e-2, `right.inSec ${clips[1].inSec}`);
  assert.equal(clips[1].startSec, 5);
  // Halves are contiguous and neither is zero-length (the old static-speed cut overlapped).
  assert.ok(Math.abs(clipEnd(clips[0]) - 5) < 1e-2, `left end ${clipEnd(clips[0])}`);
  assert.ok(Math.abs(clipEnd(clips[1]) - 20) < 1e-2, `right end ${clipEnd(clips[1])}`);
  assert.ok(clipEnd(clips[0]) <= clips[1].startSec + 1e-2, 'no overlap');
});

test('resizeClip right on a ramped clip lands where dropped (source via time-map)', () => {
  let p = createProject();
  const a = mk(0); p = addClipToTrack(p, 0, a);
  p = updateClip(p, a.id, { outSec: 4, keyframes: { speed: RAMP } });   // src 0..4 @0.5x → end 8
  p = resizeClip(p, a.id, 'right', 6);                                  // want output end 6
  const c = findClip(p, a.id).clip;
  assert.ok(Math.abs(c.outSec - 3) < 1e-2, `outSec ${c.outSec}`);       // 6 output * 0.5 = 3 source
  assert.ok(Math.abs(clipEnd(c) - 6) < 1e-2, `clipEnd ${clipEnd(c)}`);
});

test('resizeClip right on a ramp caps at source durationSec', () => {
  let p = createProject();
  const a = mk(0); p = addClipToTrack(p, 0, a);
  p = updateClip(p, a.id, { keyframes: { speed: RAMP } });
  p = resizeClip(p, a.id, 'right', 100);                                // beyond source
  assert.equal(findClip(p, a.id).clip.outSec, 10);                      // capped at durationSec
});

test('resizeClip left on a ramped clip trims source via the map, keeps the end fixed', () => {
  let p = createProject();
  const a = mk(5); p = addClipToTrack(p, 0, a);                         // start 5, src 0..10
  p = updateClip(p, a.id, { keyframes: { speed: RAMP } });              // 0.5x → clipEnd 25
  p = resizeClip(p, a.id, 'left', 9);                                   // trim 4s of output off the front
  const c = findClip(p, a.id).clip;
  assert.equal(c.startSec, 9);
  assert.ok(Math.abs(c.inSec - 2) < 1e-2, `inSec ${c.inSec}`);          // 4 output * 0.5 = 2 source
  assert.ok(Math.abs(clipEnd(c) - 25) < 1e-2, `clipEnd ${clipEnd(c)}`); // end unchanged
});

test('splitClip rebases the right half keyframe times to its new origin', () => {
  let p = createProject();
  const a = mk(0); p = addClipToTrack(p, 0, a);
  // scale zoom-punch authored in OUTPUT-local time; constant speed (no ramp).
  p = updateClip(p, a.id, { keyframes: { scale: [{ t: 0, v: 0.5 }, { t: 6, v: 1 }] } });
  p = splitClip(p, a.id, 4);                                            // cut at output 4
  const clips = p.tracks[0].clips.slice().sort((x, y) => x.startSec - y.startSec);
  const rk = clips[1].keyframes.scale;
  assert.ok(rk[0].t === 0, 'right half scale keyframes start at t=0');
  // the kf originally at t=6 is now at t=2 (6 - cut 4)
  assert.ok(rk.some((k) => Math.abs(k.t - 2) < 1e-9), `right kf rebased: ${JSON.stringify(rk)}`);
});

test('updateClip patches fields', () => {
  let p = createProject();
  const a = mk(0); p = addClipToTrack(p, 0, a);
  p = updateClip(p, a.id, { volume: 0.5, speed: 2 });
  const c = findClip(p, a.id).clip;
  assert.equal(c.volume, 0.5); assert.equal(c.speed, 2);
});

test('removeClip drops clip and closes its now-empty track', () => {
  let p = createProject();
  const a = mk(0); p = addClipToTrack(p, 0, a);
  p = addTrack(p);
  const b = mk(0); p = addClipToTrack(p, 1, b);
  p = removeClip(p, b.id);
  assert.equal(p.tracks.length, 1);       // empty track1 removed
  assert.equal(findClip(p, a.id).trackIndex, 0);
});

test('removeEmptyTracks keeps at least one track', () => {
  let p = createProject();
  p = removeEmptyTracks(p);
  assert.equal(p.tracks.length, 1);
});

test('activeClips returns bottom-to-top active clips at t', () => {
  let p = createProject();
  const base = createClip(vprobe, 'base.mp4', { startSec: 0 }); // 0-10
  p = addClipToTrack(p, 0, base);
  p = addTrack(p);
  const ov = createClip(vprobe, 'ov.mp4', { startSec: 2 });     // on track1, 2-12
  p = addClipToTrack(p, 1, ov);
  const at3 = activeClips(p, 3).map(x => x.trackIndex);
  assert.deepEqual(at3, [0, 1]); // both active, bottom first
  const at11 = activeClips(p, 11).map(x => x.trackIndex);
  assert.deepEqual(at11, [1]);   // only overlay (base ended at 10)
});

test('timelineEnd = max clipEnd across tracks', () => {
  let p = createProject();
  p = addClipToTrack(p, 0, mk(0));   // 0-10
  p = addTrack(p);
  p = addClipToTrack(p, 1, createClip(vprobe, 'x.mp4', { startSec: 8 })); // 8-18
  assert.equal(timelineEnd(p), 18);
});

test('addTrackAt inserts an empty track at index, shifting others', () => {
  let p = createProject();                 // 1 track (index 0)
  p = addClipToTrack(p, 0, mk(0));
  p = addTrackAt(p, 0);                     // new empty bottom track
  assert.equal(p.tracks.length, 2);
  assert.equal(p.tracks[0].clips.length, 0); // new empty at bottom
  assert.equal(p.tracks[1].clips.length, 1); // original shifted up
});

test('duplicateClip clones the selected clip into the same track after it', () => {
  let p = createProject();
  const a = mk(0);                       // 0-10 (mk helper already defined in this file)
  p = addClipToTrack(p, 0, a);
  p = duplicateClip(p, a.id);
  assert.equal(p.tracks[0].clips.length, 2);
  const starts = p.tracks[0].clips.map(c => c.startSec).sort((x, y) => x - y);
  assert.deepEqual(starts, [0, 10]);     // copy placed right after the original
  // ids are distinct
  const ids = new Set(p.tracks[0].clips.map(c => c.id));
  assert.equal(ids.size, 2);
});

test('detachAudio: splits a video into a muted video + a new audio clip on a new track', () => {
  let p = createProject();
  const a = mk(3);                         // video at startSec=3, 0-10 source span
  p = addClipToTrack(p, 0, a);
  const before = p.tracks.length;
  p = detachAudio(p, a.id);

  // a new track was added (bottom = index 0)
  assert.equal(p.tracks.length, before + 1);

  // original video clip is now muted, volume 0, video kept
  const vf = findClip(p, a.id);
  assert.ok(vf, 'video clip still present');
  assert.equal(vf.clip.type, 'video');
  assert.equal(vf.clip.muted, true);
  assert.equal(vf.clip.volume, 0);

  // a new audio clip exists, same source + timing, NOT muted, selected
  const all = p.tracks.flatMap(t => t.clips);
  const audio = all.find(c => c.type === 'audio');
  assert.ok(audio, 'audio clip created');
  assert.equal(audio.sourcePath, a.sourcePath);
  assert.equal(audio.startSec, a.startSec);
  assert.equal(audio.inSec, a.inSec);
  assert.equal(audio.outSec, a.outSec);
  assert.equal(audio.muted, false);
  assert.equal(audio.transform, null);
  assert.equal(audio.crop, null);
  assert.equal(p.selectedClipId, audio.id);
});

test('detachAudio: no-op on image clips / clips without audio', () => {
  let p = createProject();
  const img = createClip({ codec:'image', width:800, height:600, durationSec:5 }, 'C:\\p.png', { type:'image' });
  p = addClipToTrack(p, 0, img);
  assert.equal(detachAudio(p, img.id), p);                       // image → unchanged

  let p2 = createProject();
  const silent = createClip({ ...vprobe, hasAudio:false }, 'C:\\silent.mp4');
  p2 = addClipToTrack(p2, 0, silent);
  assert.equal(detachAudio(p2, silent.id), p2);                  // no audio stream → unchanged
});

test('detachAudio: carries pre-mute volume to the audio clip when video was muted', () => {
  let p = createProject();
  const a = mk(0);
  p = addClipToTrack(p, 0, a);
  p = updateClip(p, a.id, { muted: true, volume: 0, preMuteVolume: 0.7 });
  p = detachAudio(p, a.id);
  const audio = p.tracks.flatMap(t => t.clips).find(c => c.type === 'audio');
  assert.equal(audio.volume, 0.7);
});

test('selectionSpan covers the selected clips', () => {
  const p = { selectedClipIds: ['b'], tracks: [{ clips: [
    { id: 'a', startSec: 0, inSec: 0, outSec: 2, durationSec: 2 },
    { id: 'b', startSec: 5, inSec: 0, outSec: 3, durationSec: 3 }] }] };
  assert.deepEqual(selectionSpan(p), { start: 5, end: 8 });
});
test('selectionSpan spans a multi-clip selection across tracks', () => {
  const p = { selectedClipIds: ['a', 'c'], tracks: [
    { clips: [{ id: 'a', startSec: 1, inSec: 0, outSec: 2, durationSec: 2 }] },
    { clips: [{ id: 'c', startSec: 9, inSec: 0, outSec: 1, durationSec: 1 }] }] };
  assert.deepEqual(selectionSpan(p), { start: 1, end: 10 });
});
test('selectionSpan falls back to the single selectedClipId', () => {
  const p = { selectedClipId: 'a', tracks: [{ clips: [
    { id: 'a', startSec: 4, inSec: 0, outSec: 2, durationSec: 2 }] }] };
  assert.deepEqual(selectionSpan(p), { start: 4, end: 6 });
});
test('selectionSpan is null with nothing selected', () => {
  assert.equal(selectionSpan({ tracks: [{ clips: [] }] }), null);
});
