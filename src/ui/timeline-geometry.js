import { clipEnd } from '../model/clip.js';

export function timeToX(t, pxPerSec) { return t * pxPerSec; }
export function xToTime(x, pxPerSec) { return x / pxPerSec; }

// Given drop x and ordered clip widths, return insertion index 0..n
export function dropIndex(x, widths) {
  let acc = 0;
  for (let i = 0; i < widths.length; i++) {
    if (x < acc + widths[i]) return i;
    acc += widths[i];
  }
  return widths.length;
}

// Magnet: snap `value` to the nearest target within `threshold`; else return `value` unchanged.
export function snapValue(value, targets, threshold) {
  let best = value, bestD = threshold + 1e-9, snapped = false;
  for (const t of targets) {
    const d = Math.abs(t - value);
    if (d <= threshold && d < bestD) { bestD = d; best = t; snapped = true; }
  }
  return snapped ? best : value;
}

// Snap a dragged clip's start so EITHER its left edge (start) OR right edge (start+dur)
// lands on a target within `threshold`. Picks the closer snap. Never returns < 0.
export function snapClipStart(desiredStart, dur, targets, threshold) {
  const candidates = [];
  for (const t of targets) {
    const dStart = Math.abs(t - desiredStart);
    if (dStart <= threshold) candidates.push({ start: t, d: dStart });
    const dEnd = Math.abs(t - (desiredStart + dur));
    if (dEnd <= threshold) candidates.push({ start: t - dur, d: dEnd });
  }
  if (!candidates.length) return Math.max(0, desiredStart);
  candidates.sort((a, b) => a.d - b.d);
  return Math.max(0, candidates[0].start);
}

// ── clip layout ──────────────────────────────────────────────────────────────
// A clip's on-screen width IS its real duration. There is deliberately no
// minimum-width inflation: an inflated short clip overlaps the neighbour that
// starts right after it (its trim handles then sit on top of that neighbour)
// and pushes the visual end of the timeline past the real end, which makes the
// playhead look misaligned at one zoom and fine at another. 1px floor only so a
// sub-frame clip stays visible — select it by zooming in.
export function clipWidth(durSec, pxPerSec) {
  return Math.max(1, durSec * pxPerSec);
}

// Trim-handle width for a clip of `clipW` px: the full 11px on normal clips,
// otherwise a quarter of the body per side so at least half the clip stays
// grabbable for select/move. Below MIN_HANDLE_CLIP_W the handles would eat the
// whole clip (every click becomes a trim, the clip can never be selected), so
// they are dropped entirely — zoom in to trim a clip that small.
const MIN_HANDLE_CLIP_W = 16;
export function handleWidth(clipW) {
  if (clipW < MIN_HANDLE_CLIP_W) return 0;
  return Math.min(11, clipW / 4);
}

// Which source filmstrip frame each fixed-width tile of a clip body shows.
// The strip is laid out as ceil(clipW / tileW) tiles of a constant width instead
// of N frames flex-stretched over the body — otherwise a clip trimmed down to a
// single available frame renders that one frame blown up across the whole clip.
// Source frames are centre-samples of [0, durationSec]; each tile picks the frame
// nearest its own centre time inside the clip's [inSec, outSec] window.
export function filmstripTileIndices(clip, clipW, tileW) {
  const fs = clip.filmstrip || [];
  const N = fs.length;
  if (!N || clipW <= 0 || tileW <= 0) return [];
  const srcDur = clip.durationSec || clip.outSec || 1;
  const inF = Math.max(0, (clip.inSec || 0) / srcDur);
  const outF = Math.min(1, (clip.outSec == null ? srcDur : clip.outSec) / srcDur);
  const n = Math.max(1, Math.ceil(clipW / tileW));
  const out = [];
  for (let i = 0; i < n; i++) {
    const r = (i + 0.5) / n;                       // centre of this tile, 0..1 of the clip
    const f = inF + r * (outF - inF);              // → fraction of the SOURCE
    const idx = Math.round(f * N - 0.5);           // nearest centre-sampled source frame
    out.push(Math.min(N - 1, Math.max(0, idx)));
  }
  return out;
}

// ── gap affordance ───────────────────────────────────────────────────────────
// The "delete gap" pill is a fixed 26px circle. A gap narrower than that would
// render the pill hanging over the clips on either side, so gaps below this
// width get no button at all (zoom in to reach it).
const GAP_BTN_MIN_W = 30;
export function gapButtonFits(gapW) {
  return gapW >= GAP_BTN_MIN_W;
}

// ── magnet targets ───────────────────────────────────────────────────────────
// Everything a dragged clip / trim / blade cut can snap to: the timeline start,
// the playhead, every OTHER clip's edges, and the user's markers (a marker you
// placed by eye is worthless if a cut cannot land exactly on it).
export function snapTargets(project, excludeId, { playhead = 0, markers = [] } = {}) {
  const targets = [0, playhead, ...markers];
  for (const track of project.tracks || []) {
    for (const clip of track.clips || []) {
      if (clip.id === excludeId) continue;
      targets.push(clip.startSec);
      targets.push(clipEnd(clip));
    }
  }
  return targets;
}

// ── scroll content ───────────────────────────────────────────────────────────
// Scrollable width: the timeline itself plus a CONSTANT pixel tail. A tail
// measured in seconds scales with the zoom (4s = 60px at 54%, 960px of dead
// scroll at 857%).
export function contentWidth(tlEnd, pxPerSec, viewportW, tailPx) {
  return Math.max(viewportW || 0, tlEnd * pxPerSec + tailPx);
}

// Is a [left, left+width] px span near enough to the visible scroll window to be
// worth rendering its filmstrip? `margin` pre-fills clips just outside the view
// so a scroll does not reveal empty clips.
export function isSpanVisible(left, width, scrollLeft, viewW, margin) {
  return left < scrollLeft + viewW + margin && left + width > scrollLeft - margin;
}

// Zoom + scroll that fits [startSec, endSec] into the viewport with `padPx` on
// each side. Used by "zoom to selection" — the only sane way to trim a clip a
// few frames long without hunting for it.
export function zoomToSpan(startSec, endSec, viewW, padPx, minPx, maxPx) {
  const span = Math.max(endSec - startSec, 0.001);
  const avail = Math.max(1, viewW - padPx * 2);
  const pxPerSec = Math.max(minPx, Math.min(maxPx, avail / span));
  return { pxPerSec, scrollLeft: Math.max(0, startSec * pxPerSec - padPx) };
}

// ── filmstrip density ────────────────────────────────────────────────────────
// How many of a source's frames actually fall inside a clip's [inSec, outSec]
// window. Import samples the WHOLE source, so a clip cut out of a long capture
// may own only one or two of them.
export function framesInWindow(clip) {
  const N = (clip.filmstrip || []).length;
  if (!N) return 0;
  const srcDur = clip.durationSec || clip.outSec || 1;
  const inF = Math.max(0, (clip.inSec || 0) / srcDur);
  const outF = Math.min(1, (clip.outSec == null ? srcDur : clip.outSec) / srcDur);
  return Math.max(1, Math.round(N * (outF - inF)));
}

// Would extra frames actually change what the user sees? True only once the clip
// is drawn with more tiles than it has distinct frames for — i.e. tiles repeat.
// Deliberately NOT an import-time decision: extra frames cost an ffmpeg pass each,
// so they are fetched lazily for on-screen clips only.
export function needsDenserStrip(clip, clipW, tileW) {
  const have = framesInWindow(clip);
  if (!have) return false;
  const tiles = Math.max(1, Math.ceil(clipW / tileW));
  return tiles > have + 1;
}

// ── zoom slider mapping ──────────────────────────────────────────────────────
// The zoom range spans three orders of magnitude (0.5 px/sec fits an hour on
// screen, 600 px/sec gets at a two-frame clip). On a linear slider the whole
// useful range would sit in the leftmost tenth of the track, so the slider
// position is exponential: equal travel = equal zoom RATIO.
export const ZOOM_SLIDER_STEPS = 1000;
export function sliderToZoom(pos, minPx, maxPx) {
  const r = Math.max(0, Math.min(ZOOM_SLIDER_STEPS, pos)) / ZOOM_SLIDER_STEPS;
  return minPx * Math.pow(maxPx / minPx, r);
}
export function zoomToSlider(pxPerSec, minPx, maxPx) {
  const z = Math.max(minPx, Math.min(maxPx, pxPerSec));
  const r = Math.log(z / minPx) / Math.log(maxPx / minPx);
  return Math.round(r * ZOOM_SLIDER_STEPS);
}
