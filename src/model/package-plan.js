// package-plan.js — deciding what media a shared project has to carry.
//
// A .samet stores absolute source paths, so a project sent to someone else finds none
// of its media: the timeline draws named but empty clips and the export refuses to run.
// Relinking cannot help when the other person never had the footage. The media has to
// travel with the project.
//
// It travels trimmed. A 50-clip montage cut from 18-minute captures is a few hundred
// megabytes of used footage against tens of gigabytes of sources — the difference
// between a package you can send and one you cannot. Each clip's used range is copied
// with padding on both sides, so the person receiving it can still nudge a cut; beyond
// the padding they cannot, and that is the accepted trade.
//
// This module only decides. Cutting is ffmpeg's job (see the packager), and it copies
// without re-encoding, so nothing here loses quality.

/**
 * Clips whose source is cut to the used range. Images are single frames and audio is
 * usually a music bed the whole project draws on — both are copied whole instead,
 * because trimming them saves nothing worth the risk of an off-by-a-frame cut.
 */
function isTrimmable(c) {
  return c.type === 'video';
}

function hasMedia(c) {
  return !!(c && c.sourcePath && c.type !== 'text');
}

/**
 * Plan a package.
 *
 * @param clips   every clip in the project
 * @param padSec  seconds kept either side of each used range
 * @returns {
 *   segments: [{ sourcePath, startSec, endSec }],  cut copies, in source order
 *   whole:    [{ sourcePath }],                    files copied as they are
 *   assign:   Map(clip -> index),                  which entry each clip reads from
 * }
 *
 * `assign` indexes into segments for trimmable clips and into whole for the rest; the
 * caller knows which list a clip belongs to from its type.
 */
export function planPackage(clips, { padSec = 3 } = {}) {
  const list = (clips || []).filter(hasMedia);

  // --- whole-file copies ---
  const whole = [];
  const wholeIndex = new Map();          // sourcePath -> index in whole
  for (const c of list) {
    if (isTrimmable(c)) continue;
    if (!wholeIndex.has(c.sourcePath)) {
      wholeIndex.set(c.sourcePath, whole.length);
      whole.push({ sourcePath: c.sourcePath });
    }
  }

  // --- trimmed segments, merged per source ---
  const ranges = new Map();              // sourcePath -> [{ startSec, endSec, clips }]
  for (const c of list) {
    if (!isTrimmable(c)) continue;
    const dur = c.durationSec > 0 ? c.durationSec : Infinity;
    // The source range a clip reads is inSec..outSec whatever its speed or ramp does to
    // the output length, so that is what has to be copied.
    const startSec = Math.max(0, c.inSec - padSec);
    const endSec = Math.min(dur, c.outSec + padSec);
    if (!ranges.has(c.sourcePath)) ranges.set(c.sourcePath, []);
    ranges.get(c.sourcePath).push({ startSec, endSec, clips: [c] });
  }

  const segments = [];
  const assign = new Map();
  for (const [sourcePath, rs] of ranges) {
    rs.sort((a, b) => a.startSec - b.startSec);
    const merged = [];
    for (const r of rs) {
      const last = merged[merged.length - 1];
      // Touching counts as overlapping: two ranges that meet are one copy, not two.
      if (last && r.startSec <= last.endSec) {
        last.endSec = Math.max(last.endSec, r.endSec);
        last.clips.push(...r.clips);
      } else {
        merged.push({ startSec: r.startSec, endSec: r.endSec, clips: [...r.clips] });
      }
    }
    for (const m of merged) {
      const index = segments.length;
      segments.push({ sourcePath, startSec: m.startSec, endSec: m.endSec });
      for (const c of m.clips) assign.set(c, index);
    }
  }

  for (const c of list) {
    if (!isTrimmable(c)) assign.set(c, wholeIndex.get(c.sourcePath));
  }

  return { segments, whole, assign };
}

/**
 * The keyframe at or before `t`.
 *
 * A stream copy can only begin on a keyframe — ask for a time between two and ffmpeg
 * rewinds to the previous one anyway. Snapping deliberately means the copied file's
 * first frame is a time we know exactly, which is what lets repointProject rebase the
 * clips without guessing.
 *
 * An unknown keyframe grid (probeKeyframes resolves [] on any failure) returns `t`
 * unchanged; the packager treats that as a reason to copy the whole file instead.
 */
export function snapDownToKeyframe(keyframes, t) {
  if (!keyframes || !keyframes.length) return t;
  let best = 0;
  for (const k of keyframes) {
    if (k > t) break;
    best = k;
  }
  return best;
}

/**
 * The keyframe to start a stream copy at, as a { pts, dts } pair.
 *
 * Chosen by PTS — that is where the picture is, so a keyframe at or before the wanted
 * time guarantees nothing needed is cut off. The DTS comes back with it because that,
 * not the PTS, is what the copy gets rebased on: `-avoid_negative_ts make_zero` shifts
 * by the first packet's DTS, and with B-frames the two are a reorder depth apart.
 *
 * null when the grid is unknown; the packager then copies the whole file rather than
 * guess at an offset.
 */
export function snapDownToKeyframePair(pairs, t) {
  if (!pairs || !pairs.length) return null;
  let best = pairs[0];
  for (const p of pairs) {
    if (p.pts > t) break;
    best = p;
  }
  return best;
}

/**
 * A copy of `project` that reads from the package instead of the original sources.
 *
 * `resolved` reports what actually landed on disk, parallel to the plan:
 *   segments: [{ relPath, actualStartSec, durationSec? }]
 *   whole:    [{ relPath }]
 *
 * actualStartSec is where the copied file really begins — the keyframe the cut snapped
 * down to, not the time that was requested — so every clip reading it shifts by exactly
 * that much. Trimming without this is where a packaged project silently desyncs.
 *
 * The open project is never touched: packaging is a side errand, not an edit.
 */
export function repointProject(project, plan, resolved) {
  const segs = (resolved && resolved.segments) || [];
  const wholes = (resolved && resolved.whole) || [];

  const repoint = (c) => {
    if (!hasMedia(c)) return { ...c };
    const index = plan.assign.get(c);
    if (index == null) return { ...c };

    if (!isTrimmable(c)) {
      const w = wholes[index];
      return w ? { ...c, sourcePath: w.relPath } : { ...c };
    }

    const seg = segs[index];
    if (!seg) return { ...c };
    const shift = seg.actualStartSec || 0;
    const planned = plan.segments[index];
    return {
      ...c,
      sourcePath: seg.relPath,
      inSec: c.inSec - shift,
      outSec: c.outSec - shift,
      durationSec: seg.durationSec != null ? seg.durationSec : (planned ? planned.endSec - shift : c.durationSec),
    };
  };

  return {
    ...project,
    tracks: project.tracks.map((t) => ({ ...t, clips: t.clips.map(repoint) })),
  };
}

/**
 * Where a packaged file lives inside the package, relative to the .samet.
 * Numbered rather than named after the source: two sources can share a file name, and
 * one source can contribute several segments.
 */
export function packageRelPath(index, sourcePath) {
  const name = String(sourcePath || '').split(/[\\/]/).pop();
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot).toLowerCase() : '';
  return `medya/seg-${String(index + 1).padStart(3, '0')}${ext}`;
}
