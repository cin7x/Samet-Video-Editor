// src/model/keyframes.js — pure keyframe interpolation helpers (ESM, no deps)
import { easeFraction } from './easing.js';

export function interpolate(kfs, t) {
  if (!kfs || !kfs.length) return null;
  if (t <= kfs[0].t) return kfs[0].v;
  const last = kfs[kfs.length - 1];
  if (t >= last.t) return last.v;
  for (let i = 1; i < kfs.length; i++) {
    if (t <= kfs[i].t) {
      const a = kfs[i - 1], b = kfs[i];
      const f = (t - a.t) / ((b.t - a.t) || 1);
      return a.v + (b.v - a.v) * easeFraction(b.ease, f);
    }
  }
  return last.v;
}

export function hasKf(clip, prop) {
  return !!(clip.keyframes && clip.keyframes[prop] && clip.keyframes[prop].length);
}

// Add/replace a keyframe at time t for prop, returns new keyframes object (does not mutate input).
export function setKeyframe(keyframes, prop, t, v) {
  const kf = { ...(keyframes || {}) };
  const arr = (kf[prop] || []).filter((k) => Math.abs(k.t - t) > 1e-3);
  arr.push({ t, v });
  arr.sort((a, b) => a.t - b.t);
  kf[prop] = arr;
  return kf;
}

export function clearKeyframes(keyframes, prop) {
  const kf = { ...(keyframes || {}) };
  if (prop) delete kf[prop];
  else return {};
  return kf;
}

// ── Keyframe re-basing on split / resize ─────────────────────────────────────
// Every keyframe track is authored in OUTPUT-local seconds (0 = clip start). When an edit
// moves a clip's start (split right half, left-edge trim) or its end (right-edge trim), the
// kept keyframes must be sliced + re-based to the new window, or the right half keeps t-values
// from the OLD timeline (garbled ramp/zoom) — exactly the split/resize corruption the review
// flagged. Eased boundary segments are re-anchored with their arriving ease (a partial-ease
// is approximated by the full named ease — sub-frame error, acceptable until a bezier UI lands).

// Ease of the segment that CONTAINS output-local time `cut` (the ease of the next keyframe,
// which describes how the value arrives at `cut`). 'linear' past the last keyframe.
function easeAtCut(kfs, cut) {
  for (const k of kfs) if (k.t > cut + 1e-9) return k.ease || 'linear';
  return 'linear';
}

function mapTracks(keyframes, fn) {
  const out = {};
  for (const [prop, kfs] of Object.entries(keyframes || {})) {
    if (Array.isArray(kfs) && kfs.length) out[prop] = fn(kfs);
  }
  return out;
}

// Split every track at output-local time `cut`. Returns { left, right } keyframe objects;
// `right` is re-based so its first kept keyframe is at t=0.
export function splitKeyframesAtOutput(keyframes, cut) {
  const left = mapTracks(keyframes, (kfs) => {
    const lk = kfs.filter((k) => k.t < cut - 1e-9).map((k) => ({ ...k }));
    lk.push({ t: cut, v: interpolate(kfs, cut), ease: easeAtCut(kfs, cut) });
    return lk;
  });
  const right = mapTracks(keyframes, (kfs) => {
    const rk = [{ t: 0, v: interpolate(kfs, cut) }];
    for (const k of kfs) if (k.t > cut + 1e-9) rk.push({ ...k, t: k.t - cut });
    return rk;
  });
  return { left, right };
}

// Shift every track by `deltaOut` output-seconds (left-edge trim moves the origin forward by
// deltaOut>0). Keyframes before the new origin collapse to a single t=0 anchor at the value
// the curve had there; deltaOut<0 (extend left) keeps a constant head.
export function shiftKeyframesOutput(keyframes, deltaOut) {
  return mapTracks(keyframes, (kfs) => {
    const shifted = kfs.map((k) => ({ ...k, t: k.t - deltaOut })).filter((k) => k.t > 1e-9);
    shifted.unshift({ t: 0, v: interpolate(kfs, deltaOut) });
    return shifted;
  });
}

// Clamp every track to the output window [0, spanOut] (right-edge trim). Keyframes past
// spanOut drop, replaced by a boundary keyframe at spanOut; extending past the last keyframe
// keeps a constant tail.
export function clampKeyframesToOutput(keyframes, spanOut) {
  return mapTracks(keyframes, (kfs) => {
    const kept = kfs.filter((k) => k.t < spanOut - 1e-9).map((k) => ({ ...k }));
    kept.push({ t: spanOut, v: interpolate(kfs, spanOut), ease: easeAtCut(kfs, spanOut) });
    return kept;
  });
}

// Remove the keyframe at time t for prop (within 1e-3). Deletes the prop key entirely when it
// becomes empty, so hasKf / the export's needsReencode flip back cleanly (matches clearKeyframes
// shape — never leaves a stale empty array). Pure: returns a new object, does not mutate input.
export function removeKeyframeAt(keyframes, prop, t) {
  const kf = { ...(keyframes || {}) };
  const arr = (kf[prop] || []).filter((k) => Math.abs(k.t - t) > 1e-3);
  if (arr.length) kf[prop] = arr;
  else delete kf[prop];
  return kf;
}
