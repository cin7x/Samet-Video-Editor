import { createTrack, sortClips } from './track.js';
import { effectiveDuration, clipEnd } from './clip.js';
import { srcOffsetForOutput } from './easing.js';
import { splitKeyframesAtOutput, shiftKeyframesOutput, clampKeyframesToOutput } from './keyframes.js';

// Speed-keyframed clips map OUTPUT time → SOURCE time through the shared eased time-map, not a
// constant speed. A plain helper keeps split/resize honest with effectiveDuration/preview/export.
function hasSpeedRamp(c) { return !!(c.keyframes && c.keyframes.speed && c.keyframes.speed.length); }
// SOURCE seconds consumed over the first `outLocalSec` of OUTPUT for clip c.
function srcConsumed(c, outLocalSec) {
  return hasSpeedRamp(c) ? srcOffsetForOutput(c.keyframes.speed, outLocalSec) : outLocalSec * (c.speed || 1);
}

export function createProject() {
  return { tracks: [createTrack()], selectedClipId: null, selectedClipIds: [], outputRatio: '16:9' };
}

export function setOutputRatio(project, ratio) {
  return { ...project, outputRatio: ratio };
}

export function findClip(project, id) {
  for (let ti = 0; ti < project.tracks.length; ti++) {
    const clip = project.tracks[ti].clips.find((c) => c.id === id);
    if (clip) return { clip, trackIndex: ti };
  }
  return null;
}

function rangesOverlap(aStart, aEnd, bStart, bEnd) { return aStart < bEnd && bStart < aEnd; }

// Nearest non-overlapping startSec for a clip of duration `dur` in `track`, close to `desired`, ignoring `ignoreId`.
function resolveStart(track, dur, desired, ignoreId) {
  const others = track.clips.filter((c) => c.id !== ignoreId).sort((a, b) => a.startSec - b.startSec);
  desired = Math.max(0, desired);
  const fits = (s) => !others.some((o) => rangesOverlap(s, s + dur, o.startSec, clipEnd(o)));
  if (fits(desired)) return desired;
  const candidates = [0];
  for (const o of others) { candidates.push(clipEnd(o)); candidates.push(o.startSec - dur); }
  const valid = candidates.filter((s) => s >= 0 && fits(s));
  if (valid.length) { valid.sort((a, b) => Math.abs(a - desired) - Math.abs(b - desired)); return valid[0]; }
  return others.reduce((m, o) => Math.max(m, clipEnd(o)), 0); // fallback: after last clip
}

export function addClipToTrack(project, trackIndex, clip) {
  const ti = Math.max(0, Math.min(trackIndex, project.tracks.length - 1));
  const start = resolveStart(project.tracks[ti], effectiveDuration(clip), clip.startSec || 0, clip.id);
  const placed = { ...clip, startSec: start };
  const tracks = project.tracks.map((t, i) => (i === ti ? sortClips({ ...t, clips: [...t.clips, placed] }) : t));
  return { ...project, tracks, selectedClipId: placed.id };
}

// Append to end of the bottom (main) track — used for import.
export function appendClip(project, clip) {
  const end = project.tracks[0].clips.reduce((m, o) => Math.max(m, clipEnd(o)), 0);
  return addClipToTrack(project, 0, { ...clip, startSec: end });
}

export function removeClip(project, id) {
  const tracks = project.tracks.map((t) => ({ ...t, clips: t.clips.filter((c) => c.id !== id) }));
  const selectedClipId = project.selectedClipId === id ? null : project.selectedClipId;
  const selectedClipIds = (project.selectedClipIds || []).filter((x) => x !== id);
  return removeEmptyTracks({ ...project, tracks, selectedClipId, selectedClipIds });
}

// Remove several clips at once (multi-select delete).
export function removeClips(project, ids) {
  const set = new Set(ids);
  const tracks = project.tracks.map((t) => ({ ...t, clips: t.clips.filter((c) => !set.has(c.id)) }));
  const selectedClipId = set.has(project.selectedClipId) ? null : project.selectedClipId;
  const selectedClipIds = (project.selectedClipIds || []).filter((x) => !set.has(x));
  return removeEmptyTracks({ ...project, tracks, selectedClipId, selectedClipIds });
}

// Move clip to a track + startSec, resolving collisions by snapping. (Caller may removeEmptyTracks after.)
export function moveClip(project, id, newTrackIndex, newStartSec) {
  const found = findClip(project, id);
  if (!found) return project;
  const ti = Math.max(0, Math.min(newTrackIndex, project.tracks.length - 1));
  let tracks = project.tracks.map((t) => ({ ...t, clips: t.clips.filter((c) => c.id !== id) }));
  const start = resolveStart(tracks[ti], effectiveDuration(found.clip), newStartSec, id);
  const placed = { ...found.clip, startSec: start };
  tracks = tracks.map((t, i) => (i === ti ? sortClips({ ...t, clips: [...t.clips, placed] }) : t));
  return { ...project, tracks };
}

// Resize one edge. edge 'right': newTimelineValue = new clipEnd. edge 'left': newTimelineValue = new startSec.
export function resizeClip(project, id, edge, newTimelineValue) {
  const found = findClip(project, id);
  if (!found) return project;
  const c = found.clip;
  // Images + text have no source media → no duration cap, no speed; resize freely.
  const unbounded = c.type === 'image' || c.type === 'text';
  const ramp = !unbounded && hasSpeedRamp(c);   // map OUTPUT→SOURCE through the time-map, not c.speed
  const speed = unbounded ? 1 : (c.speed || 1);
  let next;
  if (edge === 'right') {
    let newEff = Math.max(0.05, newTimelineValue - c.startSec);
    let newOut = c.inSec + srcConsumed(c, newEff);      // ramp: eased time-map; else newEff*speed (unchanged)
    if (!unbounded) newOut = Math.min(newOut, c.durationSec);
    newOut = Math.max(c.inSec + 0.05, newOut);
    const trimmed = { ...c, outSec: newOut };
    // Re-base the kept keyframes to the new output span (achievable span if source-capped).
    const spanOut = ramp ? effectiveDuration(trimmed) : newEff;
    next = { ...trimmed, keyframes: clampKeyframesToOutput(c.keyframes, spanOut) };
  } else {
    const end = clipEnd(c);
    let newStart = Math.max(0, Math.min(newTimelineValue, end - 0.1));
    let delta = newStart - c.startSec;
    if (ramp && delta < 0) { delta = 0; newStart = c.startSec; }   // can't extend a ramp left (no source before in)
    let newIn = c.inSec + srcConsumed(c, delta);                   // ramp: time-map; else delta*speed (unchanged)
    if (!ramp && newIn < 0) { newStart -= newIn / speed; newIn = 0; delta = newStart - c.startSec; }
    newIn = Math.min(newIn, c.outSec - 0.05);
    next = { ...c, inSec: newIn, startSec: newStart, keyframes: shiftKeyframesOutput(c.keyframes, delta) };
  }
  const others = project.tracks[found.trackIndex].clips.filter((x) => x.id !== id);
  if (others.some((o) => rangesOverlap(next.startSec, clipEnd(next), o.startSec, clipEnd(o)))) return project;
  const tracks = project.tracks.map((t, i) =>
    i === found.trackIndex ? sortClips({ ...t, clips: t.clips.map((x) => (x.id === id ? next : x)) }) : t);
  return { ...project, tracks };
}

let splitCounter = 0;
export function splitClip(project, id, atGlobalSec) {
  const found = findClip(project, id);
  if (!found) return project;
  const c = found.clip;
  if (atGlobalSec <= c.startSec || atGlobalSec >= clipEnd(c)) return project;
  const cutOut = atGlobalSec - c.startSec;   // output-local split point
  // SOURCE cut frame: images advance 1:1; ramped video maps OUTPUT→SOURCE through the eased
  // time-map (the same map preview/export use); constant-speed video stays inSec+cutOut*speed.
  const cutSource = c.type === 'image' ? c.inSec + cutOut : c.inSec + srcConsumed(c, cutOut);
  splitCounter += 1;
  // Slice + re-base every keyframe track so the right half's t-values start at its new origin.
  const { left: lkf, right: rkf } = splitKeyframesAtOutput(c.keyframes, cutOut);
  const left = { ...c, outSec: cutSource, keyframes: lkf };
  const right = { ...c, id: c.id + '-s' + splitCounter, inSec: cutSource, startSec: atGlobalSec, keyframes: rkf };
  const tracks = project.tracks.map((t, i) =>
    i === found.trackIndex ? sortClips({ ...t, clips: [...t.clips.filter((x) => x.id !== id), left, right] }) : t);
  return { ...project, tracks };
}

// Remove every clip that references a given source file (used when a media item
// is deleted from the bin — its clips must leave the timeline too).
export function removeClipsBySource(project, sourcePath) {
  let changed = false;
  const tracks = project.tracks.map((t) => {
    const clips = t.clips.filter((c) => {
      if (c.sourcePath === sourcePath) { changed = true; return false; }
      return true;
    });
    return clips.length === t.clips.length ? t : { ...t, clips };
  });
  return changed ? { ...project, tracks } : project;
}

export function updateClip(project, id, patch) {
  const tracks = project.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));
  return { ...project, tracks };
}

// Close the gap immediately before `clipId` on its track: shift that clip and
// every clip after it (on the same track) left so it butts against the previous
// clip's end (or 0 if it's the first). Later spacing is preserved.
export function closeGapBefore(project, clipId) {
  const found = findClip(project, clipId);
  if (!found) return project;
  const trackClips = project.tracks[found.trackIndex].clips;
  const sorted = [...trackClips].sort((a, b) => a.startSec - b.startSec);
  const idx = sorted.findIndex((c) => c.id === clipId);
  if (idx < 0) return project;
  const target = idx === 0 ? 0 : sorted[idx - 1].startSec + effectiveDuration(sorted[idx - 1]);
  const gap = sorted[idx].startSec - target;
  if (gap <= 0.001) return project;
  const shiftIds = new Set(sorted.slice(idx).map((c) => c.id));
  const tracks = project.tracks.map((t, i) =>
    i !== found.trackIndex ? t
      : { ...t, clips: t.clips.map((c) => (shiftIds.has(c.id) ? { ...c, startSec: Math.max(0, c.startSec - gap) } : c)) });
  return { ...project, tracks };
}

let dupCounter = 0;
export function duplicateClip(project, id) {
  const found = findClip(project, id);
  if (!found) return project;
  dupCounter += 1;
  const c = found.clip;
  const copy = {
    ...c,
    id: c.id + '-dup' + dupCounter,
    startSec: clipEnd(c),                                  // place right after original (addClipToTrack snaps if needed)
    transform: c.transform ? { ...c.transform } : null,
    detachedAudioId: null,                                 // copy isn't linked to the original's split audio
    filmstrip: Array.isArray(c.filmstrip) ? [...c.filmstrip] : []
  };
  return addClipToTrack(project, found.trackIndex, copy);
}

let detachCounter = 0;
// Detach a video clip's audio into its own audio clip on a new track below, and
// mute the original video (keeps the picture, drops its sound). The audio clip
// references the SAME source file — no extra file/export cost. ("ses ayır")
export function detachAudio(project, clipId) {
  const found = findClip(project, clipId);
  if (!found) return project;
  const c = found.clip;
  if (c.type !== 'video' || c.hasAudio === false) return project;   // nothing to detach
  if (c.detachedAudioId) return project;                            // already detached
  detachCounter += 1;
  const keepVol = c.muted ? (c.preMuteVolume || 1) : (c.volume || 1);
  const audId = c.id + '-aud' + detachCounter;
  const audioClip = {
    ...c,
    id: audId,
    type: 'audio',
    name: (c.name || 'ses') + ' (ses)',
    hasAudio: true,
    muted: false,
    volume: keepVol,
    detachedAudioId: null,
    // strip visual-only fields so it behaves as pure audio
    transform: null, crop: null, fitMode: 'fit', transitionIn: null,
    keyframes: {}, filmstrip: [], thumbnailPath: null,
  };
  // New empty track at the bottom (index 0) → renders below the video (reversed
  // track order). Existing clips' ids are unchanged, only their track position.
  let next = addTrackAt(project, 0);
  // mute the video AND link it to the detached audio so the panel can offer "restore"
  next = updateClip(next, clipId, { muted: true, volume: 0, preMuteVolume: keepVol, detachedAudioId: audId });
  next = addClipToTrack(next, 0, { ...audioClip, startSec: c.startSec });   // aligns to same start; selects the audio clip
  return next;
}

// Restore (re-merge) a video clip's detached audio: remove the split-off audio
// clip, unmute the video, clear the link. ("Sesi kurtar")
export function restoreAudio(project, videoClipId) {
  const f = findClip(project, videoClipId);
  if (!f) return project;
  const v = f.clip;
  const audId = v.detachedAudioId;
  let next = project;
  if (audId && findClip(next, audId)) next = removeClip(next, audId);   // drop the split audio (+prune empty track)
  next = updateClip(next, videoClipId, { muted: false, volume: v.preMuteVolume || 1, detachedAudioId: null });
  return { ...next, selectedClipId: videoClipId };
}

export function selectClip(project, id) {
  return { ...project, selectedClipId: id, selectedClipIds: id ? [id] : [] };
}

// Largest delta (toward `delta`'s sign) that moves all `ids` together without going
// below 0 or overlapping any NON-selected clip on their tracks ("stop at the obstacle").
export function clampGroupDelta(project, ids, delta) {
  const set = new Set(ids);
  let minStart = Infinity;
  project.tracks.forEach((t) => t.clips.forEach((c) => { if (set.has(c.id)) minStart = Math.min(minStart, c.startSec); }));
  if (minStart === Infinity) return 0;
  let d = delta;
  if (minStart + d < 0) d = -minStart;                    // can't go past the start
  project.tracks.forEach((t) => {
    const sel = t.clips.filter((c) => set.has(c.id));
    const others = t.clips.filter((c) => !set.has(c.id));
    sel.forEach((s) => {
      const sStart = s.startSec, sEnd = clipEnd(s);
      others.forEach((o) => {
        const oStart = o.startSec, oEnd = clipEnd(o);
        if (d > 0 && oStart >= sEnd - 1e-6) d = Math.min(d, oStart - sEnd);   // obstacle to the right
        else if (d < 0 && oEnd <= sStart + 1e-6) d = Math.max(d, oEnd - sStart); // obstacle to the left
      });
    });
  });
  return d;
}

// Move all selected clips together by `delta` seconds (clamped, no overlap) AND,
// optionally, by `trackDelta` whole tracks up/down. The vertical shift is uniform
// (relative track spacing preserved) and all-or-nothing: it's clamped to keep every
// clip within the existing tracks, and dropped to 0 if it would overlap a non-selected
// clip on any destination track.
export function moveClips(project, ids, delta, trackDelta = 0) {
  const d = clampGroupDelta(project, ids, delta);
  const set = new Set(ids);
  const sel = [];
  project.tracks.forEach((t, ti) => t.clips.forEach((c) => { if (set.has(c.id)) sel.push({ clip: c, trackIndex: ti }); }));
  if (!sel.length) return project;

  let td = Math.round(trackDelta || 0);
  if (td !== 0) {
    const minT = Math.min(...sel.map((s) => s.trackIndex));
    const maxT = Math.max(...sel.map((s) => s.trackIndex));
    td = Math.max(-minT, Math.min(project.tracks.length - 1 - maxT, td));   // stay within existing tracks
    if (td !== 0) {
      const collide = sel.some(({ clip, trackIndex }) => {
        const ns = Math.max(0, clip.startSec + d), ne = ns + (clipEnd(clip) - clip.startSec);
        return project.tracks[trackIndex + td].clips.some((o) => !set.has(o.id) && rangesOverlap(ns, ne, o.startSec, clipEnd(o)));
      });
      if (collide) td = 0;
    }
  }

  if (Math.abs(d) < 1e-6 && td === 0) return project;

  if (td === 0) {
    const tracks = project.tracks.map((t) => sortClips({ ...t, clips: t.clips.map((c) => (set.has(c.id) ? { ...c, startSec: Math.max(0, c.startSec + d) } : c)) }));
    return { ...project, tracks };
  }

  // Relocate: pull selected clips out of every track, re-drop them at trackIndex+td.
  const moved = new Map();
  sel.forEach(({ clip, trackIndex }) => {
    const destT = trackIndex + td;
    const arr = moved.get(destT) || [];
    arr.push({ ...clip, startSec: Math.max(0, clip.startSec + d) });
    moved.set(destT, arr);
  });
  const tracks = project.tracks.map((t, ti) => {
    let clips = t.clips.filter((c) => !set.has(c.id));
    if (moved.has(ti)) clips = clips.concat(moved.get(ti));
    return sortClips({ ...t, clips });
  });
  return { ...project, tracks };
}

// Apply a patch to several clips at once (multi-select property edit) — one undo step.
export function updateClips(project, ids, patch) {
  const set = new Set(ids);
  const tracks = project.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => (set.has(c.id) ? { ...c, ...patch } : c)) }));
  return { ...project, tracks };
}

// Multi-select. `primary` (panel/preview target) defaults to the last id.
export function setSelection(project, ids, primary) {
  const list = [...new Set(ids)];
  const sel = primary != null && list.includes(primary) ? primary : (list.length ? list[list.length - 1] : null);
  return { ...project, selectedClipIds: list, selectedClipId: sel };
}

// All clip ids in visual/timeline order (track, then startSec) — for shift-range select.
export function orderedClipIds(project) {
  const out = [];
  project.tracks.forEach((t, ti) => {
    [...t.clips].sort((a, b) => a.startSec - b.startSec).forEach((c) => out.push({ id: c.id, ti, startSec: c.startSec }));
  });
  out.sort((a, b) => (a.ti - b.ti) || (a.startSec - b.startSec));
  return out.map((x) => x.id);
}

// Toggle a track view/edit flag (hidden | muted | locked).
export function setTrackFlag(project, trackIndex, flag) {
  if (!['hidden', 'muted', 'locked'].includes(flag)) return project;
  const tracks = project.tracks.map((tr, i) => (i === trackIndex ? { ...tr, [flag]: !tr[flag] } : tr));
  return { ...project, tracks };
}

export function addTrack(project) { return { ...project, tracks: [...project.tracks, createTrack()] }; }

export function addTrackAt(project, index) {
  const i = Math.max(0, Math.min(index, project.tracks.length));
  const tracks = [...project.tracks];
  tracks.splice(i, 0, createTrack());
  return { ...project, tracks };
}

export function removeEmptyTracks(project) {
  const nonEmpty = project.tracks.filter((t) => t.clips.length > 0);
  const tracks = nonEmpty.length ? nonEmpty : [project.tracks[0] || createTrack()];
  return { ...project, tracks };
}

export function activeClips(project, t) {
  const out = [];
  project.tracks.forEach((track, trackIndex) => {
    const clip = track.clips.find((c) => c.startSec <= t && t < clipEnd(c));
    if (clip) out.push({ clip, trackIndex });
  });
  return out; // bottom -> top
}

export function timelineEnd(project) {
  let end = 0;
  for (const t of project.tracks) for (const c of t.clips) end = Math.max(end, clipEnd(c));
  return end;
}

// The [start, end] span covered by the current selection, or null when nothing is
// selected. Used by "zoom to selection" — the only practical way to trim a clip a
// few frames long without hunting for it at timeline zoom.
export function selectionSpan(project) {
  const ids = (project.selectedClipIds && project.selectedClipIds.length)
    ? project.selectedClipIds
    : (project.selectedClipId ? [project.selectedClipId] : []);
  if (!ids.length) return null;
  let start = Infinity, end = -Infinity;
  for (const track of project.tracks || []) {
    for (const clip of track.clips || []) {
      if (!ids.includes(clip.id)) continue;
      start = Math.min(start, clip.startSec);
      end = Math.max(end, clipEnd(clip));
    }
  }
  return Number.isFinite(start) ? { start, end } : null;
}
