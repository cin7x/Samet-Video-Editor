// segment-plan.js — split a timeline into render windows.
//
// The single-pass composite opens one ffmpeg input per clip and keeps one overlay per
// clip alive for the whole timeline. Measured on a 50-clip project: 5.6 GB peak memory
// (the machine that reported this bug was at 97% RAM, ffmpeg at 5,591 MB, CPU at 7.5% —
// paging, not computing), ~0.015 s of filter overhead per clip per output second, and a
// hard wall at ~80 clips where the Windows command line passes 32,767 characters and
// spawn fails outright with ENAMETOOLONG.
//
// Rendering window by window fixes all three at once: only the clips overlapping a
// window enter its graph, so inputs, memory and command length stay bounded no matter
// how long the project is.
//
// Windows may only begin and end on a clip boundary that no other clip spans. Cutting
// inside a clip is not an option: a speed-keyframed clip's output length comes out of a
// time map (see effDur in command-builder.js), and a transition run needs both of its
// clips in the same graph to xfade them.

import { _internal } from './command-builder.js';

const { effDur, escapeConcatPath, CONCAT_PLACEHOLDER } = _internal;

const EPS = 1e-6;

/** Where a clip ends on the timeline. */
function clipEnd(c) {
  return c.startSec + effDur(c);
}

/** Clips that open an ffmpeg input. Text clips are drawtext overlays with no source. */
function isMedia(c) {
  return c.type !== 'text';
}

/**
 * Times that a window may start or end at.
 *
 * A clip boundary is only usable when no clip spans it — otherwise the window would cut
 * a clip in half. Clips joined by a transition are welded into one span first, so a run
 * is never divided.
 */
function cutPoints(clips) {
  // Weld transition runs: a clip with transitionIn that touches the previous clip on the
  // same track cannot be separated from it.
  const spans = [];
  const byTrack = new Map();
  for (const c of clips) {
    const ti = c.trackIndex ?? 0;
    if (!byTrack.has(ti)) byTrack.set(ti, []);
    byTrack.get(ti).push(c);
  }
  for (const trackClips of byTrack.values()) {
    const sorted = [...trackClips].sort((a, b) => a.startSec - b.startSec);
    let span = null;
    for (const c of sorted) {
      const contiguous = span && Math.abs(span.endSec - c.startSec) <= 0.02;
      if (span && c.transitionIn && contiguous) {
        span.endSec = clipEnd(c);
      } else {
        if (span) spans.push(span);
        span = { startSec: c.startSec, endSec: clipEnd(c) };
      }
    }
    if (span) spans.push(span);
  }

  const times = new Set();
  for (const s of spans) { times.add(s.startSec); times.add(s.endSec); }

  return [...times]
    .sort((a, b) => a - b)
    .filter((t) => !spans.some((s) => t > s.startSec + EPS && t < s.endSec - EPS));
}

/**
 * Plan the render windows for a timeline.
 *
 * @param clips        every clip in the export request (all tracks)
 * @param maxClips     soft cap on media clips per window; a stretch with no valid cut
 *                     inside it is emitted whole rather than dropped
 * @param maxWindowSec soft cap on window length, applied the same way
 * @returns [{ startSec, endSec, clips }] tiling [0, timelineEnd) in order
 */
export function planSegments(clips, { maxClips = 8, maxWindowSec = 60 } = {}) {
  const list = (clips || []).filter(Boolean);
  if (!list.length) return [];

  const endSec = Math.max(...list.map(clipEnd));
  const overlapping = (a, b) => list.filter((c) => c.startSec < b - EPS && clipEnd(c) > a + EPS);

  const cuts = cutPoints(list);
  // Always able to open and close the timeline, whatever the clips look like.
  const bounds = [...new Set([0, ...cuts, endSec])].sort((a, b) => a - b)
    .filter((t) => t >= -EPS && t <= endSec + EPS);

  const windows = [];
  let start = bounds[0];
  let i = 1;
  while (i < bounds.length) {
    // Grow the window one cut at a time; stop at the last candidate that still fits.
    let chosen = bounds[i];
    while (i + 1 < bounds.length) {
      const next = bounds[i + 1];
      const clipCount = overlapping(start, next).filter(isMedia).length;
      if (clipCount > maxClips || next - start > maxWindowSec) break;
      i++;
      chosen = next;
    }
    windows.push({ startSec: start, endSec: chosen, clips: overlapping(start, chosen) });
    start = chosen;
    i++;
  }

  return windows;
}

/**
 * Turn one planned window into a request the existing command builder can render.
 *
 * The window's clips are shifted so the segment starts at zero. Clips are never cut
 * here — planSegments only puts boundaries where no clip spans them, so every clip in
 * a window lies wholly inside it.
 *
 * forceEncode: a window is composited, so the copy path never applies.
 * videoOnly: this pass carries picture only; windowAudioRequest handles the sound.
 */
export function windowRequest(request, win, outPath) {
  return {
    ...request,
    clips: win.clips.map((c) => ({ ...c, startSec: c.startSec - win.startSec })),
    outPath,
    forceEncode: true,
    videoOnly: true,
  };
}

/**
 * The audio counterpart of windowRequest: one window's audio as WAV.
 *
 * The audio pass opens the same inputs as the video one, so running it over the whole
 * timeline hits the same command-line wall — at 150 clips it passes 32,767 characters
 * on its own. Windowing it too keeps every ffmpeg call bounded.
 *
 * WAV rather than AAC because PCM concatenates sample-exactly: AAC would leak its
 * ~1024-sample priming delay at every seam. padToSec holds each window to its exact
 * length so the seams cannot drift against the picture.
 */
export function windowAudioRequest(request, win, outPath) {
  return {
    ...request,
    clips: win.clips.map((c) => ({ ...c, startSec: c.startSec - win.startSec })),
    target: { ...request.target, kind: 'audio', audioFormat: 'wav' },
    padToSec: win.endSec - win.startSec,
    outPath,
  };
}

/**
 * Concat build for the rendered windows. Same shape runFfmpeg already understands for
 * the copy path: it writes concatListContent to a temp file and substitutes the
 * placeholder. Segments share one encoder and one parameter set, so -c copy is exact.
 */
export function segmentConcatBuild(files, outPath) {
  return {
    mode: 'copy',
    concatListContent: files.map((f) => `file '${escapeConcatPath(f)}'`).join('\n') + '\n',
    args: [
      '-y',
      '-f', 'concat', '-safe', '0',
      '-i', CONCAT_PLACEHOLDER,
      '-c', 'copy',
      '-progress', 'pipe:1', '-nostats',
      outPath,
    ],
  };
}

/**
 * Overall percent while window `index` reports `pct`.
 * Weighted by window duration so a long window does not tick at the same rate as a
 * short one — otherwise the bar lurches.
 */
export function overallPercent(windows, index, pct) {
  const dur = (w) => w.endSec - w.startSec;
  const total = windows.reduce((s, w) => s + dur(w), 0) || 1;
  const done = windows.slice(0, index).reduce((s, w) => s + dur(w), 0);
  const within = Math.max(0, Math.min(100, pct)) / 100 * dur(windows[index]);
  return Math.max(0, Math.min(100, Math.round((done + within) / total * 100)));
}
