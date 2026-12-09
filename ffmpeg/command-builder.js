// command-builder.js — v3 multi-track compositing export with transitions
// ESM, no external deps.
import { fontFileName } from '../src/model/fonts.js';
import { easeExpr, buildSpeedTimemap } from '../src/model/easing.js';

const CONCAT_PLACEHOLDER = '__SAMET_CONCAT_LIST__';
const TEXT_PLACEHOLDER = '__SAMET_TXT_';   // + index + '__'; runner swaps in a temp textfile path

const isGif = (c) => /\.gif$/i.test(c.sourcePath || '');
// A speed-keyframed clip: video is time-remapped via setpts, and on export (S1) its audio is
// dropped (the music track carries it). Centralized so every path mutes/branches identically.
const hasSpeedKf = (c) => !!(c.keyframes && c.keyframes.speed && c.keyframes.speed.length);
// Does this clip put sound into the mix? A source recorded without an audio stream
// (capture with sound off, screen recording, silent download) has no `[N:a]` to read,
// and one dangling `[N:a]` makes ffmpeg reject the whole graph before the first frame:
// "Stream specifier ':a' ... matches no streams" → "Error binding filtergraph
// inputs/outputs: Invalid argument". The preview plays such a clip silently; so does the
// export. hasAudio missing (a request from before the field existed) still counts as sound.
const contributesAudio = (c) =>
  c.type !== 'image' && !c.muted && c.hasAudio !== false && !hasSpeedKf(c);   // speed ramp: S1, the music track carries it

// Input args for an image/gif clip held on the timeline for effDur seconds.
// Animated GIFs must loop via -stream_loop (the gif demuxer rejects -loop);
// still images use -loop 1 with the image2 demuxer.
// A GIF is looped up to its OUT point (not just the span) so a split piece can seek
// into it (trim=start=inSec) and the tail loops instead of going black at the
// natural-duration boundary.
function imageInputArgs(c, effDurFn) {
  if (isGif(c)) return ['-stream_loop', '-1', '-t', String(c.outSec), '-i', c.sourcePath];
  return ['-loop', '1', '-t', String(effDurFn(c)), '-i', c.sourcePath];
}

/**
 * effDur(c) — effective output duration of a clip.
 * Images: their fixed display window. Videos: trimmed span / speed.
 * Speed-keyframed videos: the emergent output duration from the SAME source-driven
 * time-map the setpts remap (and clip.js effectiveDuration / preview) use — so the
 * base canvas, overlay enable window, and the stretched video stream all agree.
 */
function effDur(c) {
  const span = c.outSec - c.inSec;
  if (c.type === 'image' || c.type === 'text') return span;
  const spk = c.keyframes && c.keyframes.speed;
  if (spk && spk.length) return buildSpeedTimemap(spk, c.outSec - c.inSec).outDur;
  return span / (c.speed || 1);
}

// One drawtext filter for a text clip, drawn over the composited video. Centre at
// (cx,cy) as a fraction of the frame; fontsize scales with output height. Outline is a
// per-clip toggle (default OFF) with a colour + a width that's a fraction of the font
// size (em) — borderw=0 means no outline. Windows system font (app is win32-only).
// The text content is passed via `textfile=` + `expansion=none` so ANY characters
// (quotes, %, :, backslashes, Unicode) render literally — no fragile inline escaping.
// The `<token>` is replaced by the runner with a temp file holding the text.
function drawtextFilter(tc, H, idx) {
  const fontsize = Math.max(8, Math.round(H * (tc.fontFrac || 0.1)));
  const op = ((tc.opacity == null ? 100 : tc.opacity) / 100).toFixed(3);
  const ow = tc.outlineWidth != null ? tc.outlineWidth : 0.05;
  // width 0 (slider at min) = borderless in BOTH preview (0em stroke) and export (borderw=0).
  // Only force a >=1px floor when the user actually wants an outline with a positive width.
  const bw = (tc.outline && ow > 0) ? Math.max(1, Math.round(fontsize * ow)) : 0;
  const bcol = tc.outlineColor || '#000000';
  const cx = tc.cx == null ? 0.5 : tc.cx, cy = tc.cy == null ? 0.5 : tc.cy;
  // fontfile must be single-quoted AND have its drive colon escaped (`C\:/...`); the
  // option splitter eats a bare `:` even inside quotes.
  const dir = (process.env.WINDIR || 'C:\\Windows').replace(/\\/g, '/').replace(/:/g, '\\:');
  const fontPath = `${dir}/Fonts/${fontFileName(tc.font, tc.bold)}`;
  const start = tc.startSec, end = tc.startSec + effDur(tc);
  return `drawtext=fontfile='${fontPath}':textfile='${TEXT_PLACEHOLDER}${idx}__':expansion=none`
    + `:fontsize=${fontsize}:fontcolor=${tc.color || '#ffffff'}@${op}:borderw=${bw}:bordercolor=${bcol}@${op}`
    + `:x='(w*${cx})-(text_w/2)':y='(h*${cy})-(text_h/2)'`
    + `:enable='between(t\\,${start.toFixed(3)}\\,${end.toFixed(3)})'`;
}

// Use a fast INPUT seek (`-ss` before `-i`) ONLY for DEEP cuts. `-ss` before `-i`
// with `-hwaccel auto` drops to SOFTWARE decode → fine when it saves decoding minutes
// of pre-roll, but for a shallow/whole trim it just makes the WHOLE clip decode on the
// CPU (≈8× slower). For shallow trims we omit `-ss` and trim in the filter graph, which
// keeps hardware decode (the pre-`-ss` behavior). The trim builders mirror this flag.
const SEEK_THRESHOLD = 30;   // seconds
function wantInputSeek(c) { return c.type !== 'image' && (c.inSec || 0) > SEEK_THRESHOLD; }
// atrim that mirrors wantInputSeek (deep cut → duration; else start:end).
function audioTrim(c) { return wantInputSeek(c) ? `atrim=duration=${c.outSec - c.inSec}` : `atrim=start=${c.inSec}:end=${c.outSec}`; }

// Audio fade in/out (Ses tab). Operates in OUTPUT seconds (after atempo), where the
// clip's local time runs 0..effDur. Returns a leading-comma filter string or ''.
function audioFadeSuffix(c) {
  const fi = Math.max(0, c.fadeIn || 0), fo = Math.max(0, c.fadeOut || 0);
  const d = effDur(c);
  let s = '';
  if (fi > 0) s += `,afade=t=in:st=0:d=${Math.min(fi, d).toFixed(3)}`;
  if (fo > 0) s += `,afade=t=out:st=${Math.max(0, d - fo).toFixed(3)}:d=${Math.min(fo, d).toFixed(3)}`;
  return s;
}

// Tolerance for "this cut lands on a keyframe" / "this clip reaches the source end".
// One frame at 120fps is 8.3ms, so 5ms never swallows a real frame of error.
const CUT_EPS = 0.005;

/**
 * headIsCopyExact(c, kfMap) → bool
 * `inpoint` seeks to the keyframe at or before the in-point and emits everything from
 * there on. Measured on a 15s h264 source with a 4s GOP: inpoint 3 gave 13.09s / 392
 * frames instead of 10s / 300, with the trimmed-away head fully visible. So inSec has
 * to sit ON a keyframe — and without a keyframe list the only provable one is frame 0.
 */
function headIsCopyExact(c, kfMap) {
  if ((c.inSec || 0) <= CUT_EPS) return true;
  const kfs = kfMap && kfMap[c.sourcePath];
  return Array.isArray(kfs) && kfs.some((t) => Math.abs(t - c.inSec) <= CUT_EPS);
}

/**
 * tailIsCopyExact(c) → bool
 * `outpoint` treats the first stream to reach that DECODING timestamp as EOF, so it
 * overshoots by the B-frame reorder depth (inpoint 4 / outpoint 12 → 242 frames instead
 * of 240) and can truncate the other streams when interleaving is loose. Only an
 * untouched tail is exact, and no keyframe list can change that.
 */
function tailIsCopyExact(c) {
  if (!(c.durationSec > 0)) return false;    // unknown source length → can't prove it
  return c.outSec >= c.durationSec - CUT_EPS;
}

/**
 * needsReencode(request, opts) → bool
 * Returns true if ANY condition forces a re-encode (can't use concat-copy).
 *
 * opts.ignoreCutAlignment defers ONLY the in-point keyframe condition — the one question
 * a keyframe probe can answer. The main process uses it to ask "is this worth an ffprobe?"
 * before populating `request.sourceKeyframes`, then calls again without it.
 */
export function needsReencode(request, opts = {}) {
  const { clips, target } = request;

  // Explicit override (used as a fallback when a stream-copy output came out broken)
  if (request.forceEncode) return true;

  // AV1 output always re-encodes (can't stream-copy an H.264 source as AV1)
  if (target.codec === 'av1') return true;

  // Explicit frame-rate change can't be done by stream copy
  if (typeof target.fps === 'number' && target.fps > 0) return true;

  // Target kind forces re-encode
  if (target.kind !== 'mp4') return true;
  if (target.height != null) return true;

  // Per-clip conditions
  for (const c of clips) {
    if (c.type !== 'video') return true;
    if (c.muted) return true;
    if ((c.speed || 1) !== 1) return true;
    if ((c.volume || 1) !== 1) return true;
    if ((c.fadeIn || 0) > 0 || (c.fadeOut || 0) > 0) return true;   // audio fade needs the filter graph (copy path can't do it)
    if (c.transform != null) return true;
    if (c.crop != null) return true;
    if ((c.brightness ?? 100) !== 100 || (c.contrast ?? 100) !== 100 || (c.saturation ?? 100) !== 100 || (c.temp ?? 0) !== 0) return true;
    if ((c.opacity ?? 100) !== 100) return true;
    if (c.transitionIn != null) return true;
    if (c.keyframes && Object.values(c.keyframes).some((arr) => arr && arr.length > 0)) return true;
    // Trims the concat demuxer can't reproduce frame-for-frame. The tail check always
    // runs — a keyframe probe can't rescue an outpoint, so the caller must not waste one.
    if (!tailIsCopyExact(c)) return true;
    if (!opts.ignoreCutAlignment && !headIsCopyExact(c, request.sourceKeyframes)) return true;
  }

  // Multiple tracks
  const tracks = new Set(clips.map((c) => c.trackIndex));
  if (tracks.size > 1) return true;

  // ── Stream compatibility ────────────────────────────────────────────────
  // concat + `-c copy` writes ONE stream header for the whole output, so every
  // source has to agree with it. A mismatch is not an ffmpeg error, it is a
  // silently corrupt file.
  //   codec:      obvious.
  //   resolution: 1080p + 720p → a 1920x1080 header with 720p frames inside.
  //   fps:        30 + 60 → header says 30fps while the real rate is 44.9fps.
  //   audio:      a source without an audio stream leaves the rest of the timeline silent.
  const codecs = new Set(clips.map((c) => c.codec));
  if (codecs.size > 1) return true;
  const dims = new Set(clips.map((c) => `${c.width}x${c.height}`));
  if (dims.size > 1) return true;
  // Round: 29.97 vs 30 is the same stream for muxing purposes, 30 vs 60 is not.
  const rates = new Set(clips.map((c) => Math.round(c.fps || 0)));
  if (rates.size > 1) return true;
  const auds = new Set(clips.map((c) => c.hasAudio !== false));
  if (auds.size > 1) return true;

  // The copy path can't scale or pad, so it silently ignores the project canvas.
  // Exporting a 16:9 source in a 9:16 project would not match the preview.
  const out = request.output;
  if (out && out.width > 0 && out.height > 0) {
    const canvasAR = out.width / out.height;
    for (const c of clips) {
      if (!(c.width > 0) || !(c.height > 0)) return true;      // unknown → can't prove it matches
      if (Math.abs(c.width / c.height - canvasAR) > 0.01) return true;
    }
  }

  // Single track must be gapless from 0 (sorted by startSec)
  const sorted = [...clips].sort((a, b) => a.startSec - b.startSec);
  // First clip must start at 0
  if (sorted.length === 0 || sorted[0].startSec !== 0) return true;
  // Each clip must start exactly where the previous ended
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const prevEnd = prev.startSec + effDur(prev);
    if (Math.abs(sorted[i].startSec - prevEnd) > 0.001) return true;
  }

  return false;
}

// ---------------------------------------------------------------------------
// atempo chain helper — atempo only accepts 0.5–2.0, so chain factors
// ---------------------------------------------------------------------------

function atempoChain(speed) {
  let s = speed; const parts = [];
  while (s > 2.0 + 1e-9) { parts.push(2.0); s /= 2.0; }
  while (s < 0.5 - 1e-9) { parts.push(0.5); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-6) parts.push(Number(s.toFixed(6)));
  return parts.length ? parts : [];
}

// ---------------------------------------------------------------------------
// Piecewise-linear ffmpeg expression builder for keyframe animation
// ---------------------------------------------------------------------------

/**
 * Build a piecewise-linear ffmpeg expression from a keyframe array.
 * kfs: [{t, v}, ...] sorted by t (at least 1 entry).
 * u: a string representing the local time variable in the ffmpeg expression (e.g., 't-0').
 * Returns a string ffmpeg expression evaluating to the interpolated value at local time u.
 *
 * Strategy: build nested if(lte(u,t), ...) from right to left.
 *   - Below first kf: clamp to first value.
 *   - Above last kf: clamp to last value.
 *   - Between: linear interpolation.
 */
function piecewiseExpr(kfs, u) {
  if (!kfs || kfs.length === 0) return '0';
  if (kfs.length === 1) return String(kfs[0].v);
  // Build from right to left: start with clamp-to-last
  let expr = String(kfs[kfs.length - 1].v);
  for (let i = kfs.length - 2; i >= 0; i--) {
    const a = kfs[i];
    const b = kfs[i + 1];
    const dt = b.t - a.t;
    const dv = b.v - a.v;
    let segment;
    if (Math.abs(dt) < 1e-9) {
      segment = String(b.v);
    } else if (Math.abs(dv) < 1e-9) {
      segment = String(a.v);
    } else {
      // eased lerp: a.v + dv * ease( (u - a.t)/dt )
      const f = `((${u}-${a.t})/${dt})`;
      segment = `(${a.v}+${dv}*${easeExpr(b.ease, f)})`;
    }
    if (i === 0) {
      // First segment: handle below-first-kf clamp too
      expr = `if(lte(${u},${a.t}),${a.v},if(lte(${u},${b.t}),${segment},${expr}))`;
    } else {
      expr = `if(lte(${u},${b.t}),${segment},${expr})`;
    }
  }
  return expr;
}

// setpts expression: map source-local frame time T (seconds, after PTS-STARTPTS) to OUTPUT
// time, using the SAME timemap effectiveDuration/preview use. Monotonic, piecewise-linear in T.
// Output seconds are divided by TB (timebase) per setpts semantics.
function buildSpeedSetpts(speedKfs, srcDur) {
  const { points } = buildSpeedTimemap(speedKfs, srcDur);
  if (points.length < 2) return 'PTS-STARTPTS';
  let expr = String(points[points.length - 1].tOut);
  for (let i = points.length - 2; i >= 0; i--) {
    const a = points[i], b = points[i + 1];
    const dsrc = (b.tSrcOffset - a.tSrcOffset) || 1;
    const seg = `(${a.tOut}+${b.tOut - a.tOut}*(T-${a.tSrcOffset})/${dsrc})`;
    expr = i === 0
      ? `if(lte(T,${a.tSrcOffset}),${a.tOut},if(lte(T,${b.tSrcOffset}),${seg},${expr}))`
      : `if(lte(T,${b.tSrcOffset}),${seg},${expr})`;
  }
  return `(${expr})/TB`;
}

// ---------------------------------------------------------------------------
// Per-clip chain helpers (reused by both single-clip and run paths)
// ---------------------------------------------------------------------------

/**
 * Build video filter chain for a single clip input (before xfade or overlay).
 * Returns the chain string starting from [inputIdx:v] through scale,
 * ending WITHOUT the setpts timeline-shift (caller adds that or xfade).
 * startSec: absolute timeline start of clip (used for animated scale local-time expr).
 */
function buildClipVideoChain(c, inputIdx, { W, H }, { startSec = 0, fps = 0 } = {}) {
  let chain = `[${inputIdx}:v]`;
  if (c.type === 'image') {
    // GIF: continue from the cut point (split) and loop; still image: frame 0 for the span.
    chain += isGif(c)
      ? `trim=start=${c.inSec}:end=${c.outSec},setpts=PTS-STARTPTS`
      : `trim=end=${effDur(c)},setpts=PTS-STARTPTS`;
  } else {
    // Trim must match the input-seek choice: deep cut → `-ss` applied, frames start at
    // the in-point (PTS≈0) → trim by duration. Shallow/whole → no `-ss`, frames start at
    // the source origin (HW-decoded) → trim by start:end.
    chain += wantInputSeek(c)
      ? `trim=duration=${c.outSec - c.inSec},setpts=PTS-STARTPTS`
      : `trim=start=${c.inSec}:end=${c.outSec},setpts=PTS-STARTPTS`;
    const _spk = c.keyframes && c.keyframes.speed;
    if (_spk && _spk.length) {
      // Single-quote the expression: the piecewise if(lte(T,...),...) form contains
      // commas, which the filtergraph parser would otherwise read as filter separators.
      chain += `,setpts='${buildSpeedSetpts(_spk, c.outSec - c.inSec)}'`;
    } else if ((c.speed || 1) !== 1) {
      chain += `,setpts=PTS/${c.speed}`;
    }
    // Decimate to the output fps before scale/overlay/encode. A 120fps source exported
    // at 60 otherwise scales+overlays+encodes every 120fps frame then drops half at the
    // end — wasted work. Dropping first ≈halves the per-frame cost (after the speed setpts
    // so it's the final rate).
    if (fps > 0) chain += `,fps=${fps}`;
  }
  if (c.crop) {
    const { x: cx, y: cy, w: cw, h: ch } = c.crop;
    chain += `,crop=iw*${cw}:ih*${ch}:iw*${cx}:ih*${cy}`;
  }
  const hasScaleKf = c.keyframes && c.keyframes.scale && c.keyframes.scale.length > 0;
  if (hasScaleKf) {
    // Animated scale: scale filter with eval=frame. At THIS chain position frames are still
    // clip-local (after trim,setpts=PTS-STARTPTS, before the caller's PTS+START/TB shift), so
    // the scale `t` already runs 0..dur — use it directly. Subtracting startSec here would
    // double-offset it to negative for any clip not starting at 0 (zoom froze flat on export).
    // scale.v is normalized (0..1 fraction of canvas W).
    const u = 't';
    const scaleNorm = piecewiseExpr(c.keyframes.scale, u);
    // Use trunc to ensure even pixel width (required for some codecs)
    const exprW = `trunc(${W}*(${scaleNorm})/2)*2`;
    chain += `,scale=w='${exprW}':h=-2:eval=frame`;
  } else if (c.transform) {
    const scaledW = Math.round(c.transform.scale * W);
    chain += `,scale=${scaledW}:-2`;
  } else if (c.fitMode === 'fit') {
    // Fit inside the canvas, NO black pad — the clip is overlaid centered on the
    // base (or lower layers). Padding black here would cover anything beneath an
    // overlay clip (that was the "image covers the whole screen" bug).
    chain += `,scale=${W}:${H}:force_original_aspect_ratio=decrease`;
  } else {
    // fill / cover
    chain += `,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
  }
  // scale passes the INPUT sample aspect ratio through, so an anamorphic source (e.g.
  // 720x480 with SAR 32:27) came out 1920x1080 still tagged SAR 32:27 → DAR 512:243,
  // i.e. horizontally stretched. The canvas is square-pixel by construction; say so.
  chain += ',setsar=1';
  // Color grade (panel Renk tab) — eq + temperature via colorbalance. Maps the
  // 0-200% UI scale to ffmpeg: brightness -1..1, contrast/saturation 0..n (1=normal).
  const b = c.brightness ?? 100, ct = c.contrast ?? 100, s = c.saturation ?? 100, t = c.temp ?? 0;
  if (b !== 100 || ct !== 100 || s !== 100 || t !== 0) {
    chain += `,eq=brightness=${((b - 100) / 100).toFixed(3)}:contrast=${(ct / 100).toFixed(3)}:saturation=${(s / 100).toFixed(3)}`;
    if (t !== 0) chain += `,colorbalance=rm=${(t / 100 * 0.3).toFixed(3)}:bm=${(-t / 100 * 0.3).toFixed(3)}`;
  }
  return chain;
}

/**
 * Build audio filter chain for a single clip (atrim+asetpts+atempo+volume), no adelay.
 * Returns chain string, or null if clip adds no sound (see contributesAudio).
 */
function buildClipAudioChain(c, inputIdx) {
  if (!contributesAudio(c)) return null;
  const speed = c.speed || 1;
  const vol = c.volume || 1;
  let chain = `[${inputIdx}:a]${audioTrim(c)},asetpts=PTS-STARTPTS`;
  if (speed !== 1) {
    const parts = atempoChain(speed);
    if (parts.length) chain += ',' + parts.map((f) => `atempo=${f}`).join(',');
  }
  chain += volumeFilter(c);
  chain += audioFadeSuffix(c);
  return chain;
}

/**
 * A clip's volume: keyframe-animated or static. Used by run and standalone clips alike —
 * a clip inside a transition run used to drop its keyframes and play at the static level.
 * After asetpts=PTS-STARTPTS, t is clip-local (0 = clip start).
 */
function volumeFilter(c) {
  const kf = c.keyframes && c.keyframes.volume;
  if (kf && kf.length > 0) return `,volume='${piecewiseExpr(kf, 't')}':eval=frame`;
  const vol = c.volume || 1;
  return vol !== 1 ? `,volume=${vol}` : '';
}

// ---------------------------------------------------------------------------
// Transition run detection
// ---------------------------------------------------------------------------

/**
 * Group clips on a single track into transition runs.
 * A run is a maximal sequence of clips where each clip after the first has
 * transitionIn set AND is contiguous with the previous clip (within 0.02s).
 *
 * Returns array of { clips, isRun } where isRun = clips.length >= 2.
 */
function buildTransitionRuns(trackClips) {
  if (!trackClips || trackClips.length === 0) return [];
  const sorted = [...trackClips].sort((a, b) => a.startSec - b.startSec);
  const runs = [];
  let current = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const c = sorted[i];
    const prevEnd = prev.startSec + effDur(prev);
    const contiguous = Math.abs(prevEnd - c.startSec) <= 0.02;
    if (c.transitionIn && contiguous) {
      current.push(c);
    } else {
      runs.push({ clips: current, isRun: current.length >= 2 });
      current = [c];
    }
  }
  runs.push({ clips: current, isRun: current.length >= 2 });
  return runs;
}

// ---------------------------------------------------------------------------
// Copy path (concat demuxer, no re-encode)
// ---------------------------------------------------------------------------

function escapeConcatPath(p) {
  return p.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function buildConcatList(clips) {
  const sorted = [...clips].sort((a, b) => a.startSec - b.startSec);
  return sorted.map((c) => {
    // `outpoint` ends on the first stream to reach that DECODING timestamp, so it
    // overshoots by the B-frame reorder depth and can truncate the other streams.
    // needsReencode only lets a clip reach the copy path when it runs to the end of its
    // source, so the directive is redundant here — omitting it keeps the cut exact.
    const tail = c.durationSec > 0 && c.outSec >= c.durationSec - CUT_EPS
      ? '' : `\noutpoint ${c.outSec}`;
    return `file '${escapeConcatPath(c.sourcePath)}'\ninpoint ${c.inSec}${tail}`;
  }).join('\n') + '\n';
}

function buildCopyArgs(request) {
  return {
    mode: 'copy',
    concatListContent: buildConcatList(request.clips),
    args: [
      '-y',
      '-f', 'concat', '-safe', '0',
      '-i', CONCAT_PLACEHOLDER,
      '-c', 'copy',
      '-progress', 'pipe:1', '-nostats',
      request.outPath,
    ],
  };
}

// ---------------------------------------------------------------------------
// Encode path (compositing with filter_complex)
// ---------------------------------------------------------------------------

/**
 * Compute output canvas dimensions, accounting for target.height scaling.
 */
function canvasDims(request) {
  const { output, target } = request;
  let W, H;
  if (target.height != null) {
    H = target.height;
    W = Math.round(H * (output.width / output.height));
  } else {
    W = output.width; H = output.height;
  }
  // Even dimensions — required by H.264/AV1 encoders and avoids scale/pad
  // rounding mismatches (e.g. odd 853 vs even-rounded 854 → GIF pad crash).
  return { W: Math.round(W / 2) * 2, H: Math.round(H / 2) * 2 };
}

/**
 * Resolve output frame rate. Explicit numeric target.fps wins; otherwise keep the
 * highest source fps (so 60fps captures stay 60 instead of being forced to 30).
 */
function resolveFps(clips, target) {
  if (target && typeof target.fps === 'number' && target.fps > 0) return Math.min(target.fps, 120);
  // "Orijinal" → honour the real source fps (60→60, 120→120). NOTE: a 120fps source at
  // 120 is genuinely ~4x the encode work + file size of 30fps — that's physics, not a bug.
  // The user picks 30/60 in the dialog when they want it smaller/faster. (The old build
  // was "fast" only because it silently hardcoded the canvas to r=30 → always 30fps out.)
  const f = Math.max(0, ...clips.filter((c) => c.type !== 'image').map((c) => Math.round(c.fps || 0)));
  return f > 0 ? Math.min(f, 120) : 30;
}

/**
 * Build input args and video/audio filter chains for the compositing graph.
 * Handles transition runs (xfade/acrossfade) as well as independent clips.
 */
function buildCompositeFilters(clips, { W, H }, { audio = true, fps = 30, decode = () => ['-hwaccel', 'auto'], minDurSec = 0 } = {}) {
  const timelineDur = Math.max(...clips.map((c) => c.startSec + effDur(c)));   // includes text clips
  // Text clips are pure drawtext overlays (no input/stream) applied after compositing.
  const textClips = clips.filter((c) => c.type === 'text').sort((a, b) => a.startSec - b.startSec);
  clips = clips.filter((c) => c.type !== 'text');                              // media only below

  // Build input args per clip index.
  const inputArgs = [];
  for (const c of clips) {
    if (c.type === 'image') {
      inputArgs.push(...imageInputArgs(c, effDur));
    } else {
      // Per-input decode flags (cuvid / hwaccel / software — see decodeInputArgs).
      // `-ss c.inSec` BEFORE `-i` = fast keyframe seek (accurate since ffmpeg 2.1):
      // a 7s clip cut from minute 6 of a source no longer decodes 6 min to reach the
      // in-point (the ~60s "stuck at 0%" stall). Paired with duration-based trims.
      inputArgs.push(
        ...decode(c),
        ...(wantInputSeek(c) ? ['-ss', String(c.inSec)] : []),
        '-i', c.sourcePath
      );
    }
  }

  // Stable inputIdx per clip: position in the clips array = ffmpeg input index.
  // Keyed by the clip OBJECT, not clip.id: the export request built by the renderer
  // carries no id, and keying on `undefined` collapsed this map to a single entry (the
  // last clip) — a transition run then crossfaded the wrong source with itself.
  const clipInputIdx = new Map();
  for (let i = 0; i < clips.length; i++) clipInputIdx.set(clips[i], i);

  const filterParts = [];
  // Audio chains are kept apart so the segmented renderer can take the sound graph alone
  // (see the audio-only path's compositeAudio). Order inside filter_complex is free —
  // labels connect the chains — so the normal build just appends them.
  const audioParts = [];
  const vLabels = []; // { label, startSec, endSec, x, y }
  const aLabels = []; // '[aN]' strings

  // ── Group clips by track to detect transition runs ──────────────────────
  const byTrack = new Map();
  for (const c of clips) {
    const ti = c.trackIndex ?? 0;
    if (!byTrack.has(ti)) byTrack.set(ti, []);
    byTrack.get(ti).push(c);
  }

  // Track which clips belong to a run (skip them in the single-clip pass).
  const inRun = new Set();

  let runCounter = 0; // unique counter per run (video and audio share it)

  for (const [trackIdx, trackClips] of byTrack) {
    const runs = buildTransitionRuns(trackClips);

    for (const run of runs) {
      if (!run.isRun) continue; // single-clip "run" — handled below
      for (const c of run.clips) inRun.add(c);

      const rclips = run.clips;
      const runStart = rclips[0].startSec;

      // ── Video: build xfade chain ────────────────────────────────────────
      const firstIdx = clipInputIdx.get(rclips[0]);
      const firstVChain = buildClipVideoChain(rclips[0], firstIdx, { W, H }, { fps });
      let prevVLabel = `[rv${runCounter}_0]`;
      filterParts.push(firstVChain + prevVLabel);

      let accDur = effDur(rclips[0]);
      // Each clip's run-local start = where its content first appears (the xfade offset).
      // Audio reuses this so a survivor's delay accounts for any dropped (muted/ramp) clips
      // before it — chaining acrossfade by survivor index would mis-align them otherwise.
      const clipRunLocalStart = new Map([[rclips[0], 0]]);

      for (let k = 1; k < rclips.length; k++) {
        const rc = rclips[k];
        const { type: trType, durationSec: D } = rc.transitionIn;
        const inputIdxK = clipInputIdx.get(rc);
        const chainK = buildClipVideoChain(rc, inputIdxK, { W, H }, { fps });
        const nextVLabel = `[rv${runCounter}_${k}]`;
        filterParts.push(chainK + nextVLabel);

        const offset = Math.max(0, accDur - D);
        clipRunLocalStart.set(rc, offset);
        const isLastXfade = k === rclips.length - 1;
        const outVLabel = isLastXfade ? `[run_v${runCounter}]` : `[rvx${runCounter}_${k}]`;
        filterParts.push(
          `${prevVLabel}${nextVLabel}xfade=transition=${trType}:duration=${D}:offset=${offset}${outVLabel}`
        );

        // Output stream duration = accDur - D + effDur(rc)
        accDur = accDur - D + effDur(rc);
        prevVLabel = outVLabel;
      }

      // Time-shift the run's combined stream to runStart on the canvas.
      const shiftedVLabel = `[run_v${runCounter}_s]`;
      filterParts.push(`${prevVLabel}setpts=PTS+${runStart}/TB${shiftedVLabel}`);

      const runEndSec = runStart + accDur;
      // Center the run output (clips are now scaled-to-fit without a black pad).
      vLabels.push({ label: shiftedVLabel, startSec: runStart, endSec: runEndSec, xExpr: '(W-w)/2', yExpr: '(H-h)/2', hasExprXY: false, hasOpacity: false, trackIndex: trackIdx ?? 0 });

      // ── Audio: build acrossfade chain ───────────────────────────────────
      if (audio) {
        const runAChains = []; // { chain, clipRef }
        for (const rc of rclips) {
          const aChain = buildClipAudioChain(rc, clipInputIdx.get(rc));
          if (aChain) runAChains.push({ chain: aChain, clipRef: rc });
        }

        const allHaveAudio = runAChains.length === rclips.length;
        if (allHaveAudio && runAChains.length >= 2) {
          // Every clip in the run has audio → contiguous survivors → true acrossfade chain.
          let prevALabel = `[ra${runCounter}_0]`;
          audioParts.push(runAChains[0].chain + prevALabel);

          for (let k = 1; k < runAChains.length; k++) {
            const nextALabel = `[ra${runCounter}_${k}]`;
            audioParts.push(runAChains[k].chain + nextALabel);
            // D of the clip that *starts* this acrossfade (must exist for a run member k>=1).
            const D = runAChains[k].clipRef.transitionIn
              ? runAChains[k].clipRef.transitionIn.durationSec
              : 0.5;
            const isLastAcross = k === runAChains.length - 1;
            const outALabel = isLastAcross ? `[run_a${runCounter}]` : `[rax${runCounter}_${k}]`;
            audioParts.push(
              `${prevALabel}${nextALabel}acrossfade=d=${D}:c1=tri:c2=tri${outALabel}`
            );
            prevALabel = outALabel;
          }

          const runStartMs = Math.round(runStart * 1000);
          const delayedALabel = `[runa${runCounter}]`;
          audioParts.push(`[run_a${runCounter}]adelay=${runStartMs}:all=1${delayedALabel}`);
          aLabels.push(delayedALabel);
        } else if (runAChains.length >= 1) {
          // Some clips were dropped (muted / ramp). Acrossfade-chaining the survivors would
          // overlap the wrong pairs and collapse the run's audio by the dropped durations.
          // Instead delay each survivor to its OWN run-local video start and amix — non-adjacent
          // survivors don't overlap, so this stays in sync with the video xfade chain.
          const delayed = runAChains.map((a, idx) => {
            const lbl = `[runa${runCounter}_${idx}]`;
            const startMs = Math.round((runStart + (clipRunLocalStart.get(a.clipRef) || 0)) * 1000);
            audioParts.push(a.chain + `,adelay=${startMs}:all=1${lbl}`);
            return lbl;
          });
          if (delayed.length >= 2) {
            const outLbl = `[runa${runCounter}]`;
            audioParts.push(`${delayed.join('')}amix=inputs=${delayed.length}:normalize=0${outLbl}`);
            aLabels.push(outLbl);
          } else {
            aLabels.push(delayed[0]);
          }
        }
        // Zero audio clips in run → no audio contribution from this run.
      }

      runCounter++;
    }
  }

  // ── Single-clip pass (clips NOT in any run) ─────────────────────────────
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    if (inRun.has(c)) continue;
    if (c.type === 'audio') continue; // audio-only: no video stream

    const START = c.startSec;
    const dur = effDur(c);
    const END = START + dur;
    // Local time expression (absolute t minus clip start)
    const u = `(t-${START})`;

    let chain = buildClipVideoChain(c, i, { W, H }, { startSec: START, fps });

    // Opacity keyframes: add alpha channel and animate alpha via geq filter.
    // geq uses T (uppercase) = current frame time in seconds (local after asetpts=PTS-STARTPTS).
    // The local time expression is T (= u with T replacing t).
    const hasOpacityKf = c.keyframes && c.keyframes.opacity && c.keyframes.opacity.length > 0;
    const staticOpacity = c.opacity == null ? 100 : c.opacity;
    const hasStaticOpacity = !hasOpacityKf && staticOpacity < 100;
    if (hasOpacityKf) {
      const localU = 'T'; // geq uses T for frame time (local after PTS-STARTPTS)
      const exprA = piecewiseExpr(c.keyframes.opacity, localU);
      chain += `,format=yuva420p,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='(${exprA})*255'`;
    } else if (hasStaticOpacity) {
      // constant opacity → add an alpha channel scaled to the panel value
      chain += `,format=yuva420p,colorchannelmixer=aa=${(staticOpacity / 100).toFixed(3)}`;
    }

    chain += `,setpts=PTS+${START}/TB`;
    const vLabel = `[v${i}]`;
    chain += vLabel;
    filterParts.push(chain);

    // x/y: check keyframes for animated position
    const hasXKf = c.keyframes && c.keyframes.x && c.keyframes.x.length > 0;
    const hasYKf = c.keyframes && c.keyframes.y && c.keyframes.y.length > 0;

    // Centre a non-transformed 'fit' clip ((W-w)/2) so its letterbox area stays
    // transparent (lower layers show through); 'fill' fills the canvas (0,0);
    // transformed clips use their explicit position.
    const fitCenter = !c.transform && (c.fitMode || 'fit') === 'fit';
    let xExpr, yExpr;
    if (hasXKf) {
      const rawExpr = piecewiseExpr(c.keyframes.x, u);
      xExpr = `${W}*(${rawExpr})`;
    } else if (c.transform) {
      xExpr = String(Math.round(c.transform.x * W));
    } else {
      xExpr = fitCenter ? '(W-w)/2' : '0';
    }
    if (hasYKf) {
      const rawExpr = piecewiseExpr(c.keyframes.y, u);
      yExpr = `${H}*(${rawExpr})`;
    } else if (c.transform) {
      yExpr = String(Math.round(c.transform.y * H));
    } else {
      yExpr = fitCenter ? '(H-h)/2' : '0';
    }

    vLabels.push({
      label: vLabel,
      startSec: START,
      endSec: END,
      xExpr,
      yExpr,
      hasExprXY: hasXKf || hasYKf,
      hasOpacity: hasOpacityKf || hasStaticOpacity,
      trackIndex: c.trackIndex ?? 0,
    });
  }

  // ── Base canvas → overlay chain (bottom to top) ─────────────────────────
  // Fast path: exactly one media clip that already fills the whole canvas (fitMode 'fill',
  // no transform/crop), starts at 0, spans the timeline, with no alpha (opacity), no x/y/
  // scale keyframes, no transition, and no text overlay → map its scaled chain straight to
  // [vout]. Overlaying an opaque WxH frame on black at (0,0) equals the frame itself, so
  // this is pixel-identical; it just skips the black generator + the overlay filter.
  const singleFastPath = (() => {
    if (clips.length !== 1 || textClips.length !== 0) return false;
    if (minDurSec > timelineDur + 0.001) return false;   // needs a padded canvas behind it
    const c = clips[0];
    if (c.type !== 'video') return false;
    if ((c.startSec || 0) !== 0) return false;
    if (Math.abs(effDur(c) - timelineDur) > 0.001) return false;
    if (c.opacity != null && c.opacity < 100) return false;
    const kf = c.keyframes || {};
    if ((kf.opacity && kf.opacity.length) || (kf.x && kf.x.length) || (kf.y && kf.y.length) || (kf.scale && kf.scale.length)) return false;
    if (c.transitionIn) return false;
    if (c.crop) return false;                            // crop changes the visible region
    if (c.transform) return false;                       // a transform can letterbox (aspect != canvas) → not guaranteed full WxH
    if ((c.fitMode || 'fit') !== 'fill') return false;   // only fill/cover guarantees a full opaque WxH frame
    return true;
  })();

  if (singleFastPath && vLabels.length === 1) {
    // vLabels[0].label (e.g. '[v0]') already names the clip's scaled full-frame chain;
    // alias it straight to [vout] (null = pass-through relabel). Pixel-identical.
    filterParts.push(`${vLabels[0].label}null[vout]`);
  } else {
    // Base spans the ACTUAL content end. Transition runs COMPRESS (xfade overlaps each pair
    // by its duration), so the uncompacted timelineDur leaves a black/silent TAIL = the sum
    // of all transition durations (the "lost last N seconds" on export). Use the real end of
    // the rendered content (compacted run ends + standalone/text clip ends) instead.
    const contentEnds = [...vLabels.map((v) => v.endSec), ...textClips.map((c) => c.startSec + effDur(c))];
    // minDurSec: a segmented window must come out exactly as long as the window, or a gap
    // at its end vanishes and every later window plays early. The single pass needs none
    // of this — the next clip's own start time holds the gap open.
    const baseDur = Math.max(contentEnds.length ? Math.max(...contentEnds) : timelineDur, minDurSec);
    filterParts.push(`color=c=black:s=${W}x${H}:r=${fps}:d=${baseDur}[base]`);
    if (vLabels.length === 0) {
      filterParts.push(`[base]null[vout]`);
    } else {
      // Stack by trackIndex first (higher track = on top), then startSec — mirrors the
      // preview's zIndex=trackIndex compositing AND the renderer's (trackIndex,startSec)
      // clip order. Sorting by startSec ALONE drew a later-starting LOWER track on top of a
      // higher overlay track → the "last-seconds overlay vanished on export" bug.
      vLabels.sort((a, b) => ((a.trackIndex ?? 0) - (b.trackIndex ?? 0)) || (a.startSec - b.startSec));
      // eof_action=repeat (not pass): a clip stream can end a sub-frame before its enable
      // window does (fps decimation / trim rounding); with `pass` the black base showed
      // through on that final frame ("video ends on black"). `repeat` holds the clip's last
      // frame — and `enable` still disables the overlay past endSec, so lower layers/black
      // resume correctly after the window. The freeze is bounded to the window.
      let prevLabel = '[base]';
      for (let i = 0; i < vLabels.length; i++) {
        const { label, startSec, endSec, xExpr, yExpr, hasExprXY, hasOpacity } = vLabels[i];
        const isLast = i === vLabels.length - 1;
        const outLabel = isLast ? '[vout]' : `[ov${i}]`;
        if (hasExprXY || hasOpacity) {
          // Use expression form — format=auto allows alpha compositing
          filterParts.push(
            `${prevLabel}${label}overlay=x='${xExpr}':y='${yExpr}':enable='between(t\\,${startSec}\\,${endSec})':eof_action=repeat:format=auto${outLabel}`
          );
        } else {
          filterParts.push(
            `${prevLabel}${label}overlay=${xExpr}:${yExpr}:enable='between(t\\,${startSec}\\,${endSec})':eof_action=repeat${outLabel}`
          );
        }
        prevLabel = outLabel;
      }
    }
  }

  // ── Audio (single non-run clips) ────────────────────────────────────────
  let hasAudio = false;

  if (audio) {
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i];
      if (inRun.has(c)) continue; // run clips already handled above
      if (!contributesAudio(c)) continue;

      const START = c.startSec;
      const speed = c.speed || 1;
      const vol = c.volume || 1;

      let chain = `[${i}:a]${audioTrim(c)},asetpts=PTS-STARTPTS`;
      if (speed !== 1) {
        const parts = atempoChain(speed);
        if (parts.length) chain += ',' + parts.map((f) => `atempo=${f}`).join(',');
      }
      chain += volumeFilter(c);
      chain += audioFadeSuffix(c) + `,adelay=${Math.round(START * 1000)}:all=1[a${i}]`;
      audioParts.push(chain);
      aLabels.push(`[a${i}]`);
    }

    if (aLabels.length >= 2) {
      // aresample=async=1 regenerates monotonic timestamps — without it, adelay/amix
      // can emit a NOPTS packet at EOF → "non monotonic dts to muxer" (aac) failure,
      // seen when a detached-audio clip is on the timeline.
      audioParts.push(`${aLabels.join('')}amix=inputs=${aLabels.length}:normalize=0,aresample=async=1:first_pts=0[aout]`);
      hasAudio = true;
    } else if (aLabels.length === 1) {
      audioParts.push(`${aLabels[0]}aresample=async=1:first_pts=0[aout]`);
      hasAudio = true;
    }
  }

  // ── Text overlays (drawtext, top of stack) ──────────────────────────────
  let videoOut = '[vout]';
  const textFiles = [];   // { token, content } — runner writes each to a temp file
  if (textClips.length) {
    let prev = '[vout]';
    textClips.forEach((tc, k) => {
      const out = k === textClips.length - 1 ? '[vtxt]' : `[vtx${k}]`;
      filterParts.push(`${prev}${drawtextFilter(tc, H, k)}${out}`);
      textFiles.push({ token: `${TEXT_PLACEHOLDER}${k}__`, content: tc.text == null ? '' : String(tc.text) });
      prev = out;
    });
    videoOut = '[vtxt]';
  }

  // Any clip that introduced an alpha channel (opacity) means the video may carry
  // alpha (argb/yuva) — nvenc only accepts yuv420p, so the caller must flatten.
  const usedAlpha = vLabels.some((v) => v.hasOpacity);
  return { inputArgs, filterParts: [...filterParts, ...audioParts], audioParts, hasAudio, usedAlpha, videoOut, textFiles };
}

// ---------------------------------------------------------------------------
// Quality → encoder rate-control flags
// ---------------------------------------------------------------------------

/**
 * qualityArgs(encoder, quality) — return rate-control flags for the chosen encoder.
 * quality: 'high' | 'balanced' | 'small'  (default 'balanced' when absent)
 */
function qualityArgs(encoder, quality) {
  // `lossless` is the "Orijinal" tier: that export asks for an untouched picture, and it
  // only re-encodes at all because the trim isn't keyframe-aligned. Visually lossless, not
  // mathematically — the file grows ~2-3x over balanced, which is the trade the user picked.
  const cq  = { lossless: 19, high: 21, balanced: 25, small: 29 }[quality] ?? 25;  // h264 nvenc/qsv/amf scale
  const crf = { lossless: 17, high: 20, balanced: 23, small: 27 }[quality] ?? 23;  // libx264 scale
  // AV1 holds quality at high cq, so push the cq up → genuinely SMALL files (the
  // dialog labels AV1 "küçük"). At cq32 a high-motion 60fps capture could come out
  // BIGGER than the h264 source; cq38 balanced lands well under it.
  const av1cq  = { lossless: 24, high: 32, balanced: 38, small: 44 }[quality] ?? 38;  // av1 nvenc/qsv/amf
  const svtcrf = { lossless: 26, high: 34, balanced: 42, small: 50 }[quality] ?? 42;  // libsvtav1 (CRF 0-63)

  // ── AV1 ──
  if (encoder === 'av1_nvenc')
    return ['-rc', 'vbr', '-cq', String(av1cq), '-b:v', '0', '-preset', 'p5'];
  if (encoder === 'av1_qsv')
    return ['-global_quality', String(av1cq)];
  if (encoder === 'av1_amf')
    return ['-rc', 'cqp', '-qp_i', String(av1cq), '-qp_p', String(av1cq)];
  if (encoder === 'libsvtav1')
    return ['-crf', String(svtcrf), '-preset', '8'];  // preset 8 = fast-ish software AV1

  // ── H.264 ──
  if (encoder === 'h264_nvenc' || encoder === 'hevc_nvenc')
    return ['-rc', 'vbr', '-cq', String(cq), '-b:v', '0', '-preset', 'p5'];
  if (encoder === 'h264_qsv')
    return ['-global_quality', String(cq)];
  if (encoder === 'h264_amf')
    return ['-rc', 'cqp', '-qp_i', String(cq), '-qp_p', String(cq), '-qp_b', String(cq)];
  // libx264 (CPU fallback)
  return ['-crf', String(crf), '-preset', 'medium'];
}

// Map the chosen encoder's vendor → the right `-hwaccel` for DECODE. Critical for AV1
// sources (NVIDIA AV1 game captures): `auto` software-decodes them.
function decodeAccel(encoder) {
  if (/nvenc/.test(encoder)) return 'cuda';
  if (/qsv/.test(encoder)) return 'qsv';
  if (/amf/.test(encoder)) return 'd3d11va';   // AMD: no decode-side amf, d3d11va is the HW path
  return 'auto';                               // libx264/libsvtav1 etc. → let ffmpeg choose
}

// Per-codec explicit NVDEC ("cuvid") decoder names. Measured ~1.7x faster than the
// generic `-hwaccel cuda` on an AV1 120fps capture (2.9s vs 4.9s for a 15s clip).
function cuvidName(codec) {
  return ({ av1: 'av1_cuvid', h264: 'h264_cuvid', avc1: 'h264_cuvid', hevc: 'hevc_cuvid',
    h265: 'hevc_cuvid', vp9: 'vp9_cuvid', mpeg2video: 'mpeg2_cuvid', vc1: 'vc1_cuvid' })[(codec || '').toLowerCase()] || null;
}

// Decode flags for ONE video input, by escalation tier. The orchestrator retries with a
// safer tier on failure: cuvid (fastest) → cuda/vendor → auto → software. cuvid only for
// NVENC (NVIDIA present) + a codec it supports; everything else uses the generic hwaccel.
function decodeInputArgs(clip, encoder, request) {
  if (request.noHwaccel) return [];                            // software decode
  if (request.forceAutoDecode) return ['-hwaccel', 'auto'];    // let ffmpeg choose
  if (/nvenc/.test(encoder) && !request.noCuvid) {
    const cv = cuvidName(clip.codec);
    if (cv) return ['-c:v', cv];                               // explicit NVDEC decoder
  }
  return ['-hwaccel', decodeAccel(encoder)];                   // generic vendor hwaccel
}

function buildEncodeArgs(request, encoder) {
  const { clips, target } = request;
  const dims = canvasDims(request);
  const { W, H } = dims;

  const fps = resolveFps(clips, target);
  // Per-input decode flags. '-hwaccel auto' does NOT engage the AV1 hardware decoder
  // (measured: a 120fps AV1 capture decodes in 36s under `auto` = software, 15s under
  // `cuda`, 9s under explicit `av1_cuvid`). Modern game capture tools record AV1, so we pick
  // the fastest available decoder per source codec; the orchestrator retries with safer
  // tiers (cuvid → cuda → auto → software) if a tier fails. See decodeInputArgs.
  const decode = (clip) => decodeInputArgs(clip, encoder, request);

  // --- GIF path ---
  if (target.kind === 'gif') {
    const { inputArgs, filterParts, videoOut, textFiles } = buildCompositeFilters(clips, dims, { audio: false, fps, decode, minDurSec: request.padVideoToSec || 0 });

    // Quality → palette size + dither. Fewer colors + ordered dither = smaller file;
    // 256 colors + error-diffusion (sierra2_4a) = best gradients but largest.
    const gq = { high: { colors: 256, dither: 'sierra2_4a' },
                 balanced: { colors: 160, dither: 'bayer:bayer_scale=2' },
                 small: { colors: 64, dither: 'bayer:bayer_scale=4' } }[request.quality || target.quality] || { colors: 160, dither: 'bayer:bayer_scale=2' };
    const pg = `palettegen=max_colors=${gq.colors}`;
    const pu = `paletteuse=dither=${gq.dither}`;

    const gifSuffix = target.height
      ? `${videoOut}fps=${fps},scale=-2:${target.height}:flags=lanczos[vscaled];[vscaled]split[s0][s1];[s0]${pg}[p];[s1][p]${pu}[out]`
      : `${videoOut}fps=${fps}[vfps];[vfps]split[s0][s1];[s0]${pg}[p];[s1][p]${pu}[out]`;

    const fc = filterParts.join(';') + ';' + gifSuffix;

    return {
      mode: 'encode',
      concatListContent: null,
      textFiles,
      args: [
        '-y',
        ...inputArgs,
        '-filter_complex', fc,
        '-map', '[out]',
        '-progress', 'pipe:1', '-nostats',
        request.outPath,
      ],
    };
  }

  // --- Audio-only path ---
  if (target.kind === 'audio') {
    // Text clips still stretch the timeline — a caption outliving the last video clip
    // has to leave silence behind it — so the length is measured before they are dropped.
    // padToSec is a floor: a segmented window can hold no clips at all (a gap longer than
    // a window), and Math.max() of nothing is -Infinity, which anullsrc refuses.
    const timelineDur = Math.max(request.padToSec || 0, ...clips.map((c) => c.startSec + effDur(c)));
    // The sound is the composite graph's own audio — the very chains the MP4 export mixes —
    // so an MP3/WAV export and a segmented window's sound both match the MP4 exactly:
    // transition crossfades, volume keyframes, detached audio and all. This path used to
    // build its own simpler chains that knew neither transitions nor volume keyframes.
    // Inputs come from the same build so stream indices line up; their video streams are
    // never connected to anything, so ffmpeg does not decode them. Text clips have no
    // source and the composite build drops them (they used to reach ffmpeg as
    // `-i undefined`). The canvas size only shapes the unused video chains.
    const comp = buildCompositeFilters(clips, { W: 16, H: 16 }, { audio: true, fps: resolveFps(clips, target), decode: () => [] });
    const inputArgs = comp.inputArgs;
    let fc = comp.hasAudio ? comp.audioParts.join(';') : `anullsrc=r=48000:cl=stereo:d=${timelineDur}[aout]`;

    const isWav = target.audioFormat === 'wav';
    const codec = isWav ? 'pcm_s16le' : 'libmp3lame';
    // WAV is what the segmented renderer joins with `-c copy`, and that reads every file at
    // the first file's rate — so every window has to come out in one format. Game footage
    // is 48 kHz, a silent window (anullsrc) and most added music are 44.1 kHz; left to the
    // sources, a joined track played at the wrong speed and drifted seconds off the picture.
    const audioArgs = isWav ? ['-ar', '48000', '-ac', '2'] : ['-b:a', '192k'];

    // padToSec: the segmented renderer asks for exactly one window's worth of audio.
    // A window whose clips fall silent before its end would otherwise produce a short
    // file, and each short window pulls the rest of the concatenated audio earlier
    // against the picture. apad fills the tail, -t trims it to the window.
    let amap = '[aout]';
    const padTo = request.padToSec > 0 ? request.padToSec : 0;
    if (padTo) { fc += `;[aout]apad[aoutp]`; amap = '[aoutp]'; }

    return {
      mode: 'encode',
      concatListContent: null,
      args: [
        '-y',
        ...inputArgs,
        '-filter_complex', fc,
        '-vn',
        '-map', amap,
        '-c:a', codec,
        ...audioArgs,
        ...(padTo ? ['-t', String(padTo)] : []),
        '-progress', 'pipe:1', '-nostats',
        request.outPath,
      ],
    };
  }

  // --- MP4 encode path ---
  // videoOnly: the segmented renderer builds each window's picture on its own and takes
  // the audio from one separate full-timeline pass. Per-window AAC concatenated with
  // -c copy would leak the encoder's ~1024-sample priming delay at every seam, and a
  // long montage has enough seams for that to drift audibly against the picture.
  const wantAudio = !request.videoOnly;
  const { inputArgs, filterParts, hasAudio, usedAlpha, videoOut, textFiles } = buildCompositeFilters(clips, dims, { audio: wantAudio, fps, decode, minDurSec: request.padVideoToSec || 0 });
  let fc = filterParts.join(';');
  let vmap = videoOut;
  // Flatten any alpha (opacity) to yuv420p in-graph so nvenc accepts it (the
  // overlay's format=auto can leave argb/yuva → nvenc fails → slow CPU fallback).
  if (usedAlpha) { fc += `;${videoOut}format=yuv420p[voutf]`; vmap = '[voutf]'; }
  const quality = request.quality || 'balanced';

  const args = ['-y', ...inputArgs, '-filter_complex', fc, '-map', vmap];
  if (hasAudio && wantAudio) {
    args.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '192k');
  } else {
    args.push('-an');
  }
  args.push('-c:v', encoder, ...qualityArgs(encoder, quality));
  // 8-bit yuv420p: required by h264_nvenc (no 10-bit) and the most compatible
  // output for every player. Avoids nvenc failing → slow libx264 fallback.
  args.push('-pix_fmt', 'yuv420p');
  args.push('-progress', 'pipe:1', '-nostats');
  args.push(request.outPath);

  return {
    mode: 'encode',
    concatListContent: null,
    textFiles,
    args,
  };
}

export function buildArgs(request, encoder) {
  if (!needsReencode(request)) return buildCopyArgs(request);
  return buildEncodeArgs(request, encoder);
}

export const _internal = { CONCAT_PLACEHOLDER, atempoChain, qualityArgs, piecewiseExpr, effDur, escapeConcatPath, resolveFps };
