import { clipEnd } from './clip.js';

let tc = 0;
// hidden → excluded from preview + export composition (kept on the timeline).
// muted  → track audio silenced everywhere. locked → clips can't be moved/trimmed/cut.
export function createTrack() { tc += 1; return { id: 'track-' + tc, clips: [], hidden: false, muted: false, locked: false }; }

export function sortClips(track) {
  return { ...track, clips: [...track.clips].sort((a, b) => a.startSec - b.startSec) };
}

// time ranges [startSec, clipEnd) intersect?
export function overlaps(a, b) { return a.startSec < clipEnd(b) && b.startSec < clipEnd(a); }

export function clipAtTime(track, t) {
  return track.clips.find((c) => c.startSec <= t && t < clipEnd(c)) || null;
}

// can `clip` sit in `track` without overlapping others (ignoring the clip's own id, or ignoreId)?
export function canPlace(track, clip, ignoreId = null) {
  const skip = ignoreId !== null ? ignoreId : clip.id;
  return !track.clips.some((c) => c.id !== skip && overlaps(c, clip));
}
