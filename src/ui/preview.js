import { activeClips, timelineEnd, findClip } from '../model/project.js';
import { clipEnd, effectiveDuration } from '../model/clip.js';
import { ratioToCss } from '../model/output.js';
import { interpolate, hasKf } from '../model/keyframes.js';
import { buildSpeedTimemap, srcTimeAt } from '../model/easing.js';
import { cssColorFilter } from '../model/color.js';
import { fontCss } from '../model/fonts.js';
import { icon } from './icons.js';
import { containBox } from './preview-geometry.js';
import { t } from './i18n.js';

// ── Animated-GIF frame decoding ──────────────────────────────────────────────
// A native <img> GIF can't be paused, seeked, or bounded — it just loops forever,
// ignoring the playhead, pause, and the clip's trim/split. So GIF clips are drawn
// frame-by-frame onto a <canvas> driven by the playhead, matching the export: the
// source time is (inSec + localTime), looped over the GIF's natural duration so the
// span fills with looping frames instead of going black at the end.
const isGifSrc = (p) => /\.gif$/i.test(p || '');
const canDecodeGif = typeof ImageDecoder !== 'undefined';

// path -> Promise (while decoding) | { frames:[{bmp,endUs}], totalUs } (ready). Cached at
// module scope so re-renders / re-imports of the same GIF reuse the decoded frames.
const gifCache = new Map();
function loadGifFrames(path) {
  const existing = gifCache.get(path);
  if (existing && !existing.failed) return existing;   // reuse in-flight/ready; a failed sentinel may retry
  const job = (async () => {
    const bytes = await window.samet.readFileBytes(path);
    if (!bytes) throw new Error('gif bytes unavailable');
    const dec = new ImageDecoder({ data: bytes, type: 'image/gif' });
    await dec.tracks.ready;
    let count = dec.tracks.selectedTrack && dec.tracks.selectedTrack.frameCount;
    if (!count || count < 1) count = 1;
    const frames = [];
    let cum = 0;
    for (let i = 0; i < count; i++) {
      const { image } = await dec.decode({ frameIndex: i, completeFramesOnly: true });
      cum += image.duration || 100000;   // µs; fall back to 100ms if a frame omits it
      const bmp = await createImageBitmap(image);
      image.close();
      frames.push({ bmp, endUs: cum });
    }
    dec.close();
    const data = { frames, totalUs: cum || 1 };
    gifCache.set(path, data);            // swap the promise for the resolved data
    return data;
  })();
  // Failed decode → store a sentinel (NOT delete): syncImage only kicks a decode when the
  // cache entry is `undefined`, so a sentinel stops it from re-decoding every RAF frame (a
  // ~60/sec ImageDecoder + full-file IPC retry storm). A future explicit loadGifFrames call
  // can still retry past the sentinel.
  job.catch(() => gifCache.set(path, { failed: true }));
  gifCache.set(path, job);
  return job;
}
// Pick the frame bitmap for a source-local time (seconds), looping over the natural length.
function gifFrameAt(data, sec) {
  const totalSec = data.totalUs / 1e6;
  let us = (sec % totalSec) * 1e6;
  if (us < 0) us += data.totalUs;
  const fr = data.frames;
  for (let i = 0; i < fr.length; i++) if (us < fr[i].endUs) return fr[i].bmp;
  return fr[fr.length - 1].bmp;
}

// Preview approximation of the export xfade transition `type`, driven by progress `alpha`
// (0..1). role 'in' = incoming clip (painted on top), 'out' = outgoing clip (underneath).
// ALWAYS writes opacity + transform + clipPath so no fx ever sticks between frames.
function easeInOut(a) { a = Math.min(1, Math.max(0, a)); return a * a * (3 - 2 * a); }
function applyTransitionFx(wrap, type, alpha, role) {
  const e = easeInOut(alpha);
  let opacity = '', transform = '', clip = '';
  switch (type) {
    case 'fadeblack':            // through black: outgoing → black (first half) → incoming
      opacity = role === 'in' ? String(Math.max(0, e * 2 - 1)) : String(Math.max(0, 1 - e * 2));
      break;
    case 'slideright':           // incoming slides in from the right, over the outgoing
      if (role === 'in') transform = `translateX(${(1 - e) * 100}%)`;
      break;
    case 'wiperight':            // incoming revealed left→right over the outgoing
      if (role === 'in') clip = `inset(0 ${(1 - e) * 100}% 0 0)`;
      break;
    case 'circleopen':           // incoming revealed by an expanding circle
      if (role === 'in') clip = `circle(${e * 75}% at 50% 50%)`;
      break;
    case 'fade':                 // crossfade
    default:
      opacity = role === 'in' ? String(e) : String(1 - e);
      break;
  }
  wrap.style.opacity = opacity;
  wrap.style.transform = transform;
  wrap.style.clipPath = clip;
}

const MAX_SCALE = 6;   // max manual zoom (transform.scale, in stage-width units)

export function createPreview(container, handlers = {}) {
  const { onDragStart, onTransformPreview, onDragEnd, onFitMode, onCrop, onDeselect, onSelectClip, onTextPreview, onTextCommit } = handlers;

  function safeCall(fn, ...args) { if (typeof fn === 'function') fn(...args); }

  // ── DOM Structure ──────────────────────────────────────────────────────────
  const wrap = document.createElement('div');
  wrap.className = 'pv-stagewrap';

  const stage = document.createElement('div');
  stage.className = 'pv-stage';
  wrap.appendChild(stage);
  container.replaceChildren(wrap);

  // true briefly after a drag so the trailing synthetic click doesn't deselect
  let suppressClick = false;

  // Click in the preview → select the topmost clip whose VISIBLE rect is under the
  // cursor (click the video → video; click a small overlay → that overlay). Click
  // outside every clip → deselect. Suppressed right after a drag.
  wrap.addEventListener('click', (e) => {
    if (suppressClick || cropState) return;   // don't change selection mid-crop
    if (!project) { safeCall(onDeselect); return; }
    const rect = stage.getBoundingClientRect();
    const px = (e.clientX - rect.left) / viewZoom, py = (e.clientY - rect.top) / viewZoom;  // → stage-local px
    const { w: lw, h: lh } = stageSize();
    if (px < 0 || py < 0 || px > lw || py > lh) { safeCall(onDeselect); return; }
    const hits = activeClips(project, playhead).filter((a) => a.clip.type !== 'audio');
    hits.sort((a, b) => b.trackIndex - a.trackIndex);   // top track first
    for (const { clip } of hits) {
      const box = clipBox(clip);
      if (px >= box.left && px <= box.left + box.boxW && py >= box.top && py <= box.top + box.boxH) {
        safeCall(onSelectClip, clip.id);
        return;
      }
    }
    safeCall(onDeselect);
  });

  // ── State ──────────────────────────────────────────────────────────────────
  let project = null;
  let stageAspect = 16 / 9;
  let playhead = 0;
  let playing = false;
  let rafId = null;
  let lastNow = 0;
  let lastPrewarm = 0;   // throttle the upcoming-clip pre-decode scan (anti-stall)
  const timeListeners = [];

  // Element pool: Map<clipId, { wrap: HTMLDivElement, el: HTMLElement, type: string }>
  // Audio clips: { wrap: null, el: HTMLElement, type: 'audio' }
  const pool = new Map();

  // Selection frame overlay
  let frameEl = null;
  let movePadEl = null;
  let scaleHandle = null;

  // Text-clip resize overlay: a box with 4 corner handles around the selected text,
  // dragging a corner uniformly scales fontFrac (centre fixed). Separate from the
  // media selection frame (that one drives transform.x/y/scale, not fontFrac).
  let textFrameEl = null;

  // Keyframe-verify overlay (preview-only chrome): live interpolated speed/zoom/src
  // readout while the playhead is inside a speed-ramp or scale-punch segment, so the
  // slow-mo→realtime transition is eye-verifiable against the export.
  let kfVerifyOverlay = null;
  function ensureKfVerifyOverlay() {
    if (kfVerifyOverlay) return kfVerifyOverlay;
    kfVerifyOverlay = document.createElement('div');
    kfVerifyOverlay.className = 'kf-verify-overlay';
    kfVerifyOverlay.style.display = 'none';
    stage.appendChild(kfVerifyOverlay);
    return kfVerifyOverlay;
  }

  // Floating toolbar
  let toolbarEl = null;
  let barEl = null;        // the top pv-bar (rebuilt on language change)

  // Drag state
  let dragState = null;

  // Crop mode state
  let cropState = null; // { clipId, rectEl, dimEls[], handleEls[], barEl, startBox, rect: {x,y,w,h} in px }

  let masterVolume = 1;   // preview monitor volume (does NOT affect export — that's per-clip)
  let loopMode = false;   // loop playback over the selected clip (or whole timeline)

  // Playback region: the selected clip's span when looping a single clip, else the
  // whole timeline. Used by the RAF loop + play() so loop wraps over the right range.
  function loopRegion() {
    const tEnd = project ? timelineEnd(project) : 0;
    if (project && project.selectedClipId) {
      const f = findClip(project, project.selectedClipId);
      if (f) return { start: f.clip.startSec, end: clipEnd(f.clip) };
    }
    return { start: 0, end: tEnd };
  }

  // View zoom: a pure magnifier of the editing view (Ctrl+wheel). Does NOT change
  // the clip/output — just CSS-scales the stage so you can inspect/crop precisely.
  // 1 = original framing. All mouse→stage coordinate math divides by viewZoom.
  let viewZoom = 1, viewOX = 0, viewOY = 0;
  function applyViewTransform() {
    stage.style.transformOrigin = '0 0';
    stage.style.transform = viewZoom === 1 ? '' : `translate(${viewOX}px, ${viewOY}px) scale(${viewZoom})`;
  }

  // fit/fill/crop toolbar + fullscreen strip — inserted ABOVE the video stage
  // (after state decls so toolbarEl isn't in the TDZ when buildBar assigns it)
  barEl = buildBar();
  container.insertBefore(barEl, wrap);

  // Rebuild the top bar so its labels/tooltips pick up a language change.
  function relabel() {
    const next = buildBar();
    if (barEl && barEl.parentNode) barEl.parentNode.replaceChild(next, barEl);
    barEl = next;
  }

  // ── Ctrl + mouse-wheel: VIEW zoom (magnifier) toward the cursor. Magnifies the
  // editing view only — the clip/output is untouched. Zoom-out floors at 1×
  // (original framing). Works during crop so you can frame a tiny region.
  stage.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;               // only Ctrl+wheel zooms the view
    e.preventDefault();
    const sr = stage.getBoundingClientRect();            // current (already-transformed) screen rect
    const lx = (e.clientX - sr.left) / viewZoom;          // cursor in stage-LOCAL px
    const ly = (e.clientY - sr.top) / viewZoom;
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const nz = Math.max(1, Math.min(8, viewZoom * factor));
    viewOX += lx * (viewZoom - nz);                       // keep the cursor's point fixed
    viewOY += ly * (viewZoom - nz);
    viewZoom = nz;
    if (viewZoom === 1) { viewOX = 0; viewOY = 0; }        // snap back to exact original at 1×
    applyViewTransform();
  }, { passive: false });

  // ── Helpers ────────────────────────────────────────────────────────────────
  function fileUrl(p) { return 'file:///' + p.replace(/\\/g, '/'); }
  function notify(t) { timeListeners.forEach((cb) => cb(t)); }

  function stageSize() {
    return { w: stage.offsetWidth || 1, h: stage.offsetHeight || 1 };
  }

  // Uncropped source size AS DISPLAYED. `clip.width/height` come from the probe, but a
  // project saved before the probe understood non-square pixels / display-matrix rotation
  // still holds the coded size — which is not what the <video> draws, so the crop frame
  // and the selection box would sit next to the picture instead of on it. The loaded
  // media element already carries the corrected intrinsic size; prefer it.
  function sourceSize(clip) {
    const entry = pool.get(clip.id);
    const el = entry && entry.el;
    if (el && el.videoWidth > 0 && el.videoHeight > 0) return { w: el.videoWidth, h: el.videoHeight };
    if (el && el.naturalWidth > 0 && el.naturalHeight > 0) return { w: el.naturalWidth, h: el.naturalHeight };
    return { w: clip.width || 16, h: clip.height || 9 };
  }

  // Aspect ratio of the DISPLAYED content (crop-aware). Must match the export,
  // which crops first then scales the cropped region preserving ITS aspect.
  function contentAspect(clip) {
    const { w: sw, h: sh } = sourceSize(clip);
    if (clip.crop && clip.crop.w > 0 && clip.crop.h > 0) {
      return (clip.crop.w * sw) / (clip.crop.h * sh);
    }
    return sw / sh;
  }

  // The box crop mode gives the clip: the WHOLE uncropped source, fitted inside the
  // stage. Crop mode must ignore the clip's move/zoom transform — that box can be far
  // bigger than the stage, and `.pv-stage` is overflow:hidden, so the crop frame's
  // handles would sit outside the visible area with no way to grab them.
  function cropStageBox(clip) {
    const { w: sw, h: sh } = stageSize();
    const { w, h } = sourceSize(clip);
    return containBox(w / h, sw, sh);
  }

  // Compute the clip's display box in px relative to stage.
  // Returns { left, top, boxW, boxH } always in px.
  // Uses interpolated keyframe values at current playhead when available.
  // For null-transform clips, derives the box from normalizeTransform so that
  // the box hugs the actual (letterboxed) video rect, not the full stage.
  function clipBox(clip) {
    const { w: sw, h: sh } = stageSize();
    const hasKfX = hasKf(clip, 'x');
    const hasKfY = hasKf(clip, 'y');
    const hasKfScale = hasKf(clip, 'scale');
    const base = clip.transform || null;

    if (!base && !hasKfX && !hasKfY && !hasKfScale) {
      // Fill (objectFit: cover) fills the entire stage → frame hugs the full stage.
      if ((clip.fitMode || 'fit') === 'fill' && !clip.crop) {
        return { left: 0, top: 0, boxW: sw, boxH: sh };
      }
      // Fit (contain): use the normalizeTransform-derived letterbox rect so the
      // frame hugs the actual visible video, not the full stage.
      const nt = normalizeTransform(clip);
      const aspect = contentAspect(clip);
      const boxW = nt.scale * sw;
      const boxH = boxW / aspect;
      return { left: nt.x * sw, top: nt.y * sh, boxW, boxH };
    }

    const lt = playhead - (clip.startSec || 0);
    const x = hasKfX ? interpolate(clip.keyframes.x, lt) : (base ? base.x : 0);
    const y = hasKfY ? interpolate(clip.keyframes.y, lt) : (base ? base.y : 0);
    const scale = hasKfScale ? interpolate(clip.keyframes.scale, lt) : (base ? base.scale : 1);

    const aspect = contentAspect(clip);
    const clampedScale = Math.max(0.05, Math.min(MAX_SCALE, scale));
    const boxW = clampedScale * sw;
    const boxH = boxW / aspect;
    // Center when x/y aren't explicitly set (scale-only keyframe) so the selection frame +
    // hit-test track the centered box, matching applyWrapStyle + the export. [5-agent SEV-1]
    const xSet = hasKfX || !!base;
    const ySet = hasKfY || !!base;
    return {
      left: xSet ? x * sw : (sw - boxW) / 2,
      top: ySet ? y * sh : (sh - boxH) / 2,
      boxW,
      boxH,
    };
  }

  // Apply WRAP (outer container) position/size — the box that owns the clip display area.
  // kfTransform: { x, y, scale } with null values for non-keyframed props (use clip base).
  function applyWrapStyle(wrapEl, clip, trackIndex, kfTransform = null) {
    wrapEl.style.position = 'absolute';
    wrapEl.style.zIndex = String(trackIndex + 1);
    wrapEl.style.overflow = 'hidden';

    // While THIS clip is being cropped it gets the whole-source stage box instead of its
    // transform box, so the crop frame always lies fully inside the visible stage. The
    // guard also survives a mid-crop re-render (playhead tick, window resize), which
    // would otherwise snap the wrap back and desync the overlay.
    if (cropState && cropState.clipId === clip.id) {
      const b = cropStageBox(clip);
      wrapEl.style.width = b.width + 'px';
      wrapEl.style.height = b.height + 'px';
      wrapEl.style.left = b.left + 'px';
      wrapEl.style.top = b.top + 'px';
      wrapEl._boxPx = { w: b.width, h: b.height };
      return;
    }

    const hasKfX = hasKf(clip, 'x');
    const hasKfY = hasKf(clip, 'y');
    const hasKfScale = hasKf(clip, 'scale');

    if (!clip.transform && !hasKfX && !hasKfY && !hasKfScale) {
      if (clip.crop) {
        // Cropped but no manual transform: size the wrap to the CROPPED content aspect,
        // letterboxed/filled within the stage (the rect normalizeTransform yields). A
        // full-stage 100%×100% wrap would render a portrait crop letterboxed inside the
        // 16:9 box → tiny/offset until the user nudges it. Sizing here fixes it on apply.
        const { w: sw, h: sh } = stageSize();
        const nt = normalizeTransform(clip);
        const aspect = contentAspect(clip);
        const bW = nt.scale * sw, bH = bW / aspect;
        wrapEl.style.width = bW + 'px';
        wrapEl.style.height = bH + 'px';
        wrapEl.style.left = (nt.x * sw) + 'px';
        wrapEl.style.top = (nt.y * sh) + 'px';
        wrapEl._boxPx = { w: bW, h: bH };
        return;
      }
      wrapEl.style.left = '0';
      wrapEl.style.top = '0';
      wrapEl.style.width = '100%';
      wrapEl.style.height = '100%';
      { const { w, h } = stageSize(); wrapEl._boxPx = { w, h }; }
      return;
    }

    const { w: sw, h: sh } = stageSize();
    const aspect = contentAspect(clip);
    const base = clip.transform || { x: 0, y: 0, scale: 1 };
    const x = (kfTransform && hasKfX && kfTransform.x !== null) ? kfTransform.x : base.x;
    const y = (kfTransform && hasKfY && kfTransform.y !== null) ? kfTransform.y : base.y;
    const scale = (kfTransform && hasKfScale && kfTransform.scale !== null) ? kfTransform.scale : base.scale;

    const clampedScale = Math.max(0.05, Math.min(MAX_SCALE, scale));
    const boxW = clampedScale * sw;
    const boxH = boxW / aspect;
    // Center x/y for the CURRENT scale when not explicitly set (scale-only keyframe). Matches the
    // export overlay's (W-w)/2 every frame, so a scale-only zoom stays centered in BOTH — preview
    // was drifting to the top-left because x fell back to 0. [5-agent review SEV-1]
    const xSet = (kfTransform && hasKfX && kfTransform.x !== null) || !!clip.transform;
    const ySet = (kfTransform && hasKfY && kfTransform.y !== null) || !!clip.transform;
    wrapEl.style.width = boxW + 'px';
    wrapEl.style.height = boxH + 'px';
    wrapEl.style.left = (xSet ? x * sw : (sw - boxW) / 2) + 'px';
    wrapEl.style.top = (ySet ? y * sh : (sh - boxH) / 2) + 'px';
    wrapEl._boxPx = { w: boxW, h: boxH };
  }

  // Apply media EL position/size inside the wrap, honoring crop + fitMode.
  function applyMediaStyle(el, clip, wrapEl) {
    // While THIS clip is being cropped, always show the full uncropped source
    // (letterbox/contain) so a re-render (e.g. window resize) doesn't apply the
    // crop and desync the crop overlay.
    if (cropState && cropState.clipId === clip.id) {
      el.style.position = 'absolute'; el.style.left = '0'; el.style.top = '0';
      el.style.width = '100%'; el.style.height = '100%'; el.style.objectFit = 'contain';
      return;
    }
    const c = clip.crop;

    if (!c) {
      // No crop: el fills wrap, objectFit handles fitMode
      el.style.position = 'absolute';
      el.style.left = '0';
      el.style.top = '0';
      el.style.width = '100%';
      el.style.height = '100%';
      // full-frame: use fitMode; transform (overlay): box already matches aspect so fill is correct
      if (clip.transform) {
        el.style.objectFit = 'fill';
      } else {
        el.style.objectFit = (clip.fitMode === 'fill') ? 'cover' : 'contain';
      }
      return;
    }

    // Crop is set: render the cropped region into the wrap box, honoring fitMode, no distortion.
    // boxW/boxH = wrap pixel dimensions. MUST use offsetWidth/Height (layout-local px) NOT
    // getBoundingClientRect — when the view is zoomed in, the stage carries a CSS scale()
    // transform, so getBoundingClientRect returns boxW*viewZoom. mediaW = innerW/cw would then
    // blow past the browser's ~16384px texture limit → black frame on apply.
    const boxPx = wrapEl._boxPx;
    const boxW = (boxPx && boxPx.w) || wrapEl.offsetWidth || wrapEl.getBoundingClientRect().width || 1;
    const boxH = (boxPx && boxPx.h) || wrapEl.offsetHeight || wrapEl.getBoundingClientRect().height || 1;

    const { x: cx, y: cy, w: cw, h: ch } = c;
    // Source dimensions (fallback to 16:9)
    const srcW = clip.width || 1920;
    const srcH = clip.height || 1080;
    const cropAspect = (cw * srcW) / (ch * srcH);
    const boxAspect = boxW / boxH;

    let innerW, innerH;
    if (clip.fitMode === 'fill') {
      // cover: crop region fills the box, may overflow (clipped by wrap's overflow:hidden)
      if (cropAspect > boxAspect) {
        innerH = boxH;
        innerW = boxH * cropAspect;
      } else {
        innerW = boxW;
        innerH = boxW / cropAspect;
      }
    } else {
      // contain / letterbox: crop region fully visible within the box
      if (cropAspect > boxAspect) {
        innerW = boxW;
        innerH = boxW / cropAspect;
      } else {
        innerH = boxH;
        innerW = boxH * cropAspect;
      }
    }

    const innerLeft = (boxW - innerW) / 2;
    const innerTop = (boxH - innerH) / 2;

    // Media sized so its crop region exactly fills the inner area
    const mediaW = innerW / cw;
    const mediaH = innerH / ch;
    const mediaLeft = innerLeft - cx * mediaW;
    const mediaTop = innerTop - cy * mediaH;

    el.style.position = 'absolute';
    el.style.width = mediaW + 'px';
    el.style.height = mediaH + 'px';
    el.style.left = mediaLeft + 'px';
    el.style.top = mediaTop + 'px';
    el.style.objectFit = 'fill'; // media is already sized to correct aspect; fill = no distortion
  }

  function getOrCreateElement(clip) {
    if (pool.has(clip.id)) return pool.get(clip.id);
    let el;
    const type = clip.type;

    if (type === 'text') {
      el = document.createElement('div');
      el.className = 'pv-text';
      el.addEventListener('mousedown', (e) => beginTextDrag(e, clip.id));
      el.addEventListener('click', (e) => e.stopPropagation());   // don't bubble to the deselect handler
      pool.set(clip.id, { wrap: null, el, type });
      return pool.get(clip.id);
    }
    const gif = type === 'image' && isGifSrc(clip.sourcePath) && canDecodeGif;
    if (type === 'image') {
      if (gif) {
        el = document.createElement('canvas');   // frame-driven; native <img> can't be bounded
      } else {
        el = document.createElement('img');
        el.draggable = false;
      }
      el.style.display = 'block';
    } else if (type === 'audio') {
      el = document.createElement('audio');
      el.preload = 'auto';
      el.style.display = 'none';
      // Audio has no wrap
      pool.set(clip.id, { wrap: null, el, type });
      return pool.get(clip.id);
    } else {
      el = document.createElement('video');
      el.playsInline = true;
      el.preload = 'auto';   // decode ahead so a cut to a fresh clip doesn't stall ~1s
      el.style.display = 'block';
    }

    // Visual clips get a wrap div
    const wrapEl = document.createElement('div');
    wrapEl.className = 'pv-layer';

    pool.set(clip.id, { wrap: wrapEl, el, type, gif });
    return pool.get(clip.id);
  }

  function syncVideo(entry, clip, t) {
    const el = entry.el;
    const srcUrl = fileUrl(clip.sourcePath);
    if (el.dataset.clipId !== clip.id) {
      el.src = srcUrl;
      el.dataset.clipId = clip.id;
      el.load();
    }
    const lt = t - clip.startSec;
    // Speed: keyframe-animated or static
    let speed = clip.speed || 1;
    let target;
    if (hasKf(clip, 'speed')) {
      speed = Math.max(0.1, interpolate(clip.keyframes.speed, lt)); // playbackRate = instantaneous eased speed
      // Cache the time-map on the entry; rebuild only when the speed kfs / trim change.
      // Avoids rebuilding the sampled map every RAF frame. Uses the SAME map as export.
      const mapKey = clip.id + '|' + clip.inSec + '|' + clip.outSec + '|' + JSON.stringify(clip.keyframes.speed);
      if (entry._speedMapKey !== mapKey) {
        entry._speedMap = buildSpeedTimemap(clip.keyframes.speed, clip.outSec - clip.inSec);
        entry._speedMapKey = mapKey;
      }
      target = Math.max(0, clip.inSec + srcTimeAt(entry._speedMap, lt));
    } else {
      target = Math.max(0, clip.inSec + lt * speed);
    }
    // While playing: only correct LARGE drift — per-frame seeking would fight native
    // playback and freeze the video. While PAUSED (seek/scrub/frame-step): always set
    // the exact time. The old 0.25s threshold meant a 1-frame step (~0.033s @30fps)
    // never moved the video — you had to press ~8× to cross 0.25s before it updated.
    if (!playing || Math.abs(el.currentTime - target) > 0.25) {
      try { el.currentTime = target; } catch (_) {}
    }
    const rate = Math.min(16, Math.max(0.1, speed));
    if (el.playbackRate !== rate) el.playbackRate = rate;
    // Ramp clips export with NO audio (S1: music track carries it), so mute them in preview
    // too — otherwise preview is audible where export is silent (preview≠export).
    const silent = !!clip.muted || hasKf(clip, 'speed');
    if (el.muted !== silent) el.muted = silent;
    // Base monitor volume — compute the FINAL value (master * fade) then write once so a
    // steady frame never re-writes el.volume (also covers a volume keyframe).
    let baseVol;
    if (hasKf(clip, 'volume')) baseVol = Math.min(1, Math.max(0, interpolate(clip.keyframes.volume, lt)));
    else baseVol = Math.min(1, clip.volume != null ? clip.volume : 1);
    let vol = (silent ? 0 : baseVol) * masterVolume;

    // Audio fade in/out (Ses tab) — ramp against `lt` (the RAF timeline-local position,
    // 0..dur). lt is smooth + reliable and spans the whole clip; el.currentTime can
    // update coarsely during native playback, which squashed the fade-OUT into the last
    // moment. Linear ramp matches the export afade (curve=tri).
    const fi = clip.fadeIn || 0, fo = clip.fadeOut || 0;
    if ((fi > 0 || fo > 0) && !silent) {
      const dur = effectiveDuration(clip);   // clip's timeline span (ramp-aware via the time-map)
      let f = 1;
      if (fi > 0 && lt < fi) f = Math.min(f, Math.max(0, lt / fi));
      if (fo > 0 && lt > dur - fo) f = Math.min(f, Math.max(0, (dur - lt) / fo));
      vol = vol * f;
    }
    if (Math.abs(el.volume - vol) > 1e-3) el.volume = vol;
    if (playing && el.paused) el.play().catch(() => {});
  }

  function syncImage(entry, clip, t) {
    const el = entry.el;
    if (entry.gif) {
      const data = gifCache.get(clip.sourcePath);
      if (data && data.frames) {
        const lt = Math.max(0, t - clip.startSec);
        const bmp = gifFrameAt(data, (clip.inSec || 0) + lt);   // continue-from-cut + loop
        if (entry._gifBmp !== bmp) {
          if (el.width !== bmp.width) el.width = bmp.width;       // sizes the drawing buffer
          if (el.height !== bmp.height) el.height = bmp.height;
          const ctx = entry._ctx || (entry._ctx = el.getContext('2d'));
          ctx.drawImage(bmp, 0, 0);
          entry._gifBmp = bmp;
        }
      } else if (data === undefined) {
        loadGifFrames(clip.sourcePath);   // kick off decode once; a later frame draws it
      }
      return;
    }
    const srcUrl = fileUrl(clip.sourcePath);
    if (el.src !== srcUrl && el.dataset.clipId !== clip.id) {
      el.src = srcUrl;
      el.dataset.clipId = clip.id;
    }
  }

  // ── Transition crossfade helper ────────────────────────────────────────────
  /**
   * Find the clip preceding clipB on the same track if clipB has a transitionIn
   * active at time t. Returns { clip, trackIndex } or null.
   */
  function findTransitionPrevClip(proj, clipB, t) {
    if (!clipB.transitionIn) return null;
    const { durationSec: D } = clipB.transitionIn;
    if (t < clipB.startSec || t >= clipB.startSec + D) return null;

    for (let ti = 0; ti < proj.tracks.length; ti++) {
      const track = proj.tracks[ti];
      const hasB = track.clips.some((c) => c.id === clipB.id);
      if (!hasB) continue;
      for (const c of track.clips) {
        if (c.id === clipB.id) continue;
        // Ramp-aware end (clipEnd→effectiveDuration→time-map); the old inline /(speed||1)
        // mis-placed a ramped predecessor so the preview crossfade was dropped vs export.
        const cEnd = clipEnd(c);
        if (Math.abs(cEnd - clipB.startSec) <= 0.05) {
          return { clip: c, trackIndex: ti };
        }
      }
    }
    return null;
  }

  // ── Layer Render ───────────────────────────────────────────────────────────
  function renderLayers(t, now) {
    if (!project) {
      for (const entry of pool.values()) {
        if (entry.wrap) entry.wrap.remove();
        else entry.el.remove();
      }
      pool.clear();
      updateSelectionFrame(null, null);
      return;
    }

    // Hidden tracks are excluded from the composition (kept on the timeline).
    const active = activeClips(project, t).filter((a) => {
      const tk = project.tracks[a.trackIndex];
      return !(tk && tk.hidden);
    });
    const activeIds = new Set(active.map((a) => a.clip.id));

    // ── Transition crossfade: collect fading-out previous clips ──────────────
    const transitionExtras = []; // { clip, trackIndex, alpha, type }
    const bOpacities = new Map(); // clipId -> { alpha, type } for the incoming clip

    const anyTransition = active.some((a) => a.clip.transitionIn);
    if (anyTransition) for (const { clip } of active) {
      if (!clip.transitionIn) continue;
      const { durationSec: D, type: trType } = clip.transitionIn;
      if (t < clip.startSec || t >= clip.startSec + D) continue;
      const alpha = (t - clip.startSec) / D;
      bOpacities.set(clip.id, { alpha, type: trType });
      const prevResult = findTransitionPrevClip(project, clip, t);
      if (prevResult) {
        transitionExtras.push({
          clip: prevResult.clip,
          trackIndex: prevResult.trackIndex,
          alpha,
          type: trType,
        });
        activeIds.add(prevResult.clip.id); // keep alive so it isn't pruned
      }
    }

    // Remove elements no longer active (includes transition extras via activeIds)
    for (const [id, entry] of pool.entries()) {
      if (!activeIds.has(id)) {
        if (entry.wrap) entry.wrap.remove();
        else entry.el.remove();
      }
    }

    // Add/update active elements (bottom → top order)
    for (const { clip, trackIndex } of active) {
      const entry = getOrCreateElement(clip);
      const lt = t - clip.startSec; // clip-local time

      if (clip.type === 'text') { renderTextLayer(entry, clip, trackIndex); continue; }

      if (clip.type === 'audio') {
        if (!document.body.contains(entry.el)) {
          document.body.appendChild(entry.el);
        }
        // Apply volume keyframe to audio element
        if (hasKf(clip, 'volume') && !clip.muted) {
          const vol = Math.min(1, Math.max(0, interpolate(clip.keyframes.volume, lt)));
          entry.el.volume = vol * masterVolume;
        }
        syncVideo(entry, clip, t);
      } else {
        // Ensure wrap is in stage (el is inside wrap)
        if (!stage.contains(entry.wrap)) {
          stage.appendChild(entry.wrap);
        }
        if (!entry.wrap.contains(entry.el)) {
          entry.wrap.appendChild(entry.el);
        }

        // Compute interpolated transform at local time
        const kfTransform = {
          x: hasKf(clip, 'x') ? interpolate(clip.keyframes.x, lt) : null,
          y: hasKf(clip, 'y') ? interpolate(clip.keyframes.y, lt) : null,
          scale: hasKf(clip, 'scale') ? interpolate(clip.keyframes.scale, lt) : null,
        };

        applyWrapStyle(entry.wrap, clip, trackIndex, kfTransform);
        applyMediaStyle(entry.el, clip, entry.wrap);
        { const f = cssColorFilter(clip); if (entry.el._lastFilter !== f) { entry.el.style.filter = f; entry.el._lastFilter = f; } }

        // Reset any transition fx; the transition branch re-applies it. Without this a
        // slide/wipe/circle would stick (transform/clip-path) after the transition window.
        entry.wrap.style.transform = '';
        entry.wrap.style.clipPath = '';

        // Opacity: keyframe > typed transition > static panel opacity
        const staticOp = (clip.opacity == null ? 100 : clip.opacity) / 100;
        if (hasKf(clip, 'opacity')) {
          const op = Math.min(1, Math.max(0, interpolate(clip.keyframes.opacity, lt)));
          entry.wrap.style.opacity = String(op);
        } else if (bOpacities.has(clip.id)) {
          const fx = bOpacities.get(clip.id);
          applyTransitionFx(entry.wrap, fx.type, fx.alpha, 'in');
        } else {
          // Write unconditionally: the keyframe / transition / transition-extras paths also
          // set wrap.style.opacity without a shared cache, so memoizing here would skip the
          // reset-to-static after a fade → a clip stuck dark. Write is cheap.
          entry.wrap.style.opacity = staticOp < 1 ? String(staticOp) : '';
        }

        if (clip.type === 'image') {
          syncImage(entry, clip, t);
        } else {
          syncVideo(entry, clip, t);
        }
      }

      // Track-level mute overrides per-clip audio (applied after sync, which set it).
      const tk = project.tracks[trackIndex];
      if (tk && tk.muted && entry.el && entry.type !== 'image' && entry.el.muted !== true) entry.el.muted = true;
    }

    // Render transition-previous clips (fading out) that aren't normally active
    for (const { clip, trackIndex, alpha, type } of transitionExtras) {
      if (active.some((a) => a.clip.id === clip.id)) continue; // already rendered above
      const entry = getOrCreateElement(clip);
      if (clip.type !== 'audio' && entry.wrap) {
        if (!stage.contains(entry.wrap)) stage.appendChild(entry.wrap);
        if (!entry.wrap.contains(entry.el)) entry.wrap.appendChild(entry.el);
        applyWrapStyle(entry.wrap, clip, trackIndex);
        applyMediaStyle(entry.el, clip, entry.wrap);
        { const f = cssColorFilter(clip); if (entry.el._lastFilter !== f) { entry.el.style.filter = f; entry.el._lastFilter = f; } }
        applyTransitionFx(entry.wrap, type, alpha, 'out');
        if (clip.type === 'image') {
          syncImage(entry, clip, t);
        } else {
          syncVideo(entry, clip, t);
        }
      }
    }

    // ── Pre-warm upcoming clips (anti-stall) ─────────────────────────────────
    // A B-split makes a new clip id → a fresh <video> that must load()+seek the
    // instant the playhead crosses the cut, freezing playback ~1s right there.
    // While playing, set src + seek the in-point of clips starting within the next
    // ~1.5s so their first frame is already decoded before they go active.
    if (playing && (now == null || now - lastPrewarm > 200)) {
      lastPrewarm = now == null ? lastPrewarm : now;
      const AHEAD = 1.5;
      for (const track of project.tracks) {
        for (const clip of track.clips) {
          if (clip.type !== 'video' || activeIds.has(clip.id)) continue;
          const dt = clip.startSec - t;
          if (dt <= 0 || dt > AHEAD) continue;
          const entry = getOrCreateElement(clip);
          if (entry.el.dataset.clipId !== clip.id) {
            entry.el.src = fileUrl(clip.sourcePath);
            entry.el.dataset.clipId = clip.id;
            entry.el.load();
          }
          const want = Math.max(0, clip.inSec || 0);
          if (Math.abs(entry.el.currentTime - want) > 0.2) {
            try { entry.el.currentTime = want; } catch (_) {}
          }
          if (!entry.el.paused) entry.el.pause();
        }
      }
    }

    // ── Keyframe-verify overlay ──────────────────────────────────────────────
    // Show live interpolated speed/zoom/src for the TOP active clip whenever it has a
    // speed ramp or scale punch, so the ramp boundary is eye-verifiable vs the export.
    // Preview-only chrome (pointer-events:none); text update only — cheap per frame.
    {
      const overlayEl = ensureKfVerifyOverlay();
      const top = active.length ? active[active.length - 1] : null;
      const clip = top && top.clip;
      if (clip && clip.type !== 'audio' && (hasKf(clip, 'speed') || hasKf(clip, 'scale'))) {
        const lt = t - clip.startSec;
        const sp = hasKf(clip, 'speed') ? interpolate(clip.keyframes.speed, lt) : (clip.speed || 1);
        const sc = hasKf(clip, 'scale') ? interpolate(clip.keyframes.scale, lt) : null;
        // src offset: reuse the map syncVideo already cached on the entry this frame
        // (same map as export); fall back to the linear form if no speed kfs.
        const entry = pool.get(clip.id);
        let target;
        if (hasKf(clip, 'speed') && entry && entry._speedMap) {
          target = Math.max(0, clip.inSec + srcTimeAt(entry._speedMap, lt));
        } else {
          target = Math.max(0, clip.inSec + lt * (clip.speed || 1));
        }
        overlayEl.textContent = `${sp.toFixed(2)}×` + (sc != null ? ` · zoom ${sc.toFixed(2)}` : '') + ` · src ${target.toFixed(3)}s`;
        overlayEl.style.display = 'block';
      } else {
        overlayEl.style.display = 'none';
      }
    }

    // Update selection frame
    const selId = project.selectedClipId;
    const selEntry = active.find((a) => a.clip.id === selId);
    // Hide the selection frame + toolbar during playback, while cropping, and when
    // nothing is selected. The !cropState guard is critical: a stray re-render mid-crop
    // (e.g. the first ResizeObserver tick) would otherwise re-add the frame ON TOP of
    // the crop overlay, so the frame's resize handles steal the crop drag → the first
    // crop attempt "resizes" instead of cropping.
    if (selId && selEntry && selEntry.clip.type !== 'text' && !playing && !cropState) {
      updateSelectionFrame(selEntry.clip, selEntry.trackIndex);
    } else {
      updateSelectionFrame(null, null);   // text shows its own .sel outline; nothing else selected
    }
    // Text clips: show 4 corner resize handles (uniform fontFrac scale) around the
    // selected text. Hidden during playback / cropping / when no text is selected.
    if (selId && selEntry && selEntry.clip.type === 'text' && !playing && !cropState) {
      updateTextFrame(selEntry.clip);
    } else if (textFrameEl) {
      textFrameEl.style.display = 'none';
    }
  }

  // ── Selection Frame ────────────────────────────────────────────────────────
  function ensureFrameEl() {
    if (frameEl) return;

    frameEl = document.createElement('div');
    frameEl.className = 'pv-frame';

    // Interior move pad — grab the centre to reposition the clip. Added first so
    // the corner handles (appended after) paint on top and win at the corners.
    const movePad = document.createElement('div');
    movePad.className = 'pv-frame-move';
    movePadEl = movePad;
    frameEl.appendChild(movePad);
    movePad.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!project || !project.selectedClipId) return;
      const found = findClip(project, project.selectedClipId);
      if (!found) return;
      const clip = found.clip;
      const { w, h } = stageSize();
      const startTransform = normalizeTransform(clip);
      dragState = {
        clipId: clip.id,
        mode: 'move',
        started: false,
        startX: e.clientX,
        startY: e.clientY,
        startTransform: { ...startTransform },
        stageW: w,
        stageH: h,
      };
    });

    // Four corner handles for aspect-locked resize
    const cornerDefs = [
      { cls: 'nw', anchor: 'se' },
      { cls: 'ne', anchor: 'sw' },
      { cls: 'sw', anchor: 'ne' },
      { cls: 'se', anchor: 'nw' },
    ];

    for (const { cls, anchor } of cornerDefs) {
      const h = document.createElement('div');
      h.className = `pv-handle ${cls}`;
      h.dataset.corner = cls;
      h.dataset.anchor = anchor;
      frameEl.appendChild(h);

      h.addEventListener('mousedown', (e) => {
        e.stopPropagation();
        e.preventDefault();
        if (!project || !project.selectedClipId) return;
        const found = findClip(project, project.selectedClipId);
        if (!found) return;
        const clip = found.clip;
        const { w: sw, h: sh } = stageSize();
        const startTransform = normalizeTransform(clip);
        // Compute anchor corner position in px at drag start
        const boxW = startTransform.scale * sw;
        const aspect = contentAspect(clip);
        const boxH = boxW / aspect;
        const left = startTransform.x * sw;
        const top = startTransform.y * sh;
        // Anchor is the OPPOSITE corner — stays fixed during resize
        const anchorX = anchor.includes('e') ? left + boxW : left;
        const anchorY = anchor.includes('s') ? top + boxH : top;
        dragState = {
          clipId: clip.id,
          mode: 'resize',
          started: false,
          corner: cls,
          anchor,
          anchorX,
          anchorY,
          startX: e.clientX,
          startY: e.clientY,
          startTransform: { ...startTransform },
          stageW: sw,
          stageH: sh,
          aspect,
        };
      });
    }

  }

  function normalizeTransform(clip) {
    if (clip.transform) return { ...clip.transform };
    const { w: sw, h: sh } = stageSize();
    const a = contentAspect(clip);
    const stageA = sw / sh;
    let vW, vH;
    if (clip.fitMode === 'fill') {
      // cover: clip is larger than stage in one dimension
      if (a > stageA) { vH = sh; vW = sh * a; } else { vW = sw; vH = sw / a; }
    } else {
      // fit / contain: clip letterboxed inside stage
      if (a > stageA) { vW = sw; vH = sw / a; } else { vH = sh; vW = sh * a; }
    }
    const scale = vW / sw;   // unclamped: fill (cover) can exceed 1 → manual zoom starts seamless
    return { x: (sw - vW) / 2 / sw, y: (sh - vH) / 2 / sh, scale };
  }

  // ── Text resize frame (corner handles → uniform fontFrac scale) ──────────────
  function ensureTextFrameEl() {
    if (textFrameEl) return;
    textFrameEl = document.createElement('div');
    textFrameEl.className = 'pv-textframe';
    textFrameEl.style.display = 'none';
    // 4 corner handles — reuse the media frame's pv-handle look.
    for (const cls of ['nw', 'ne', 'sw', 'se']) {
      const h = document.createElement('div');
      h.className = `pv-handle ${cls}`;
      h.dataset.corner = cls;
      h.addEventListener('mousedown', (e) => {
        e.stopPropagation();   // don't also start a body (cx/cy) move
        e.preventDefault();
        if (!project || !project.selectedClipId) return;
        const found = findClip(project, project.selectedClipId);
        if (!found || found.clip.type !== 'text') return;
        const clip = found.clip;
        // Text on-screen centre (the element is translate(-50%,-50%) over cx,cy), in screen px.
        const r = entryTextRect(clip.id);
        if (!r) return;
        const centerX = r.left + r.width / 2;
        const centerY = r.top + r.height / 2;
        const startDist = Math.hypot(e.clientX - centerX, e.clientY - centerY);
        dragState = {
          clipId: clip.id,
          mode: 'textresize',
          started: false,
          startX: e.clientX,
          startY: e.clientY,
          centerX, centerY,
          startDist,
          startFontFrac: clip.fontFrac || 0.1,
        };
      });
      textFrameEl.appendChild(h);
    }
    stage.appendChild(textFrameEl);
  }

  // Screen-px bounding rect of a text clip's rendered element (zoom-immune: it's the
  // real on-screen rect, already including any view-zoom CSS transform on the stage).
  function entryTextRect(clipId) {
    const entry = pool.get(clipId);
    if (!entry || entry.type !== 'text') return null;
    return entry.el.getBoundingClientRect();
  }

  // Position the text resize frame over the selected text element. Coordinates are
  // stage-LOCAL px (÷viewZoom) because the frame is a child of the (CSS-scaled) stage.
  // The handle box is clamped to a MINIMUM size (centred on the text) so the 4 corner
  // handles stay separated + clickable for tiny text — and so they don't blanket the
  // text centre (which would steal the body-move click). This only affects where the
  // handles are drawn; the text size (fontFrac) is unchanged.
  const TEXTFRAME_MIN = 56;   // stage-local px; > 2× handle width so corners never touch
  function updateTextFrame(clip) {
    ensureTextFrameEl();
    const r = clip ? entryTextRect(clip.id) : null;
    if (!r) { textFrameEl.style.display = 'none'; return; }
    const stageRect = stage.getBoundingClientRect();
    const cx = (r.left + r.width / 2 - stageRect.left) / viewZoom;   // text centre, stage-local
    const cy = (r.top + r.height / 2 - stageRect.top) / viewZoom;
    const w = Math.max(TEXTFRAME_MIN, r.width / viewZoom);
    const h = Math.max(TEXTFRAME_MIN, r.height / viewZoom);
    textFrameEl.style.left = (cx - w / 2) + 'px';
    textFrameEl.style.top = (cy - h / 2) + 'px';
    textFrameEl.style.width = w + 'px';
    textFrameEl.style.height = h + 'px';
    textFrameEl.style.display = 'block';
  }

  // ── Top bar: fit/fill/crop toolbar + fullscreen — sits ABOVE the video ───────
  function buildBar() {
    const bar = document.createElement('div');
    bar.className = 'pv-bar';

    toolbarEl = document.createElement('div');
    toolbarEl.className = 'pv-toolbar';
    toolbarEl.style.display = 'none';
    const defs = [['fit', t('Sığdır')], ['fill', t('Doldur')], ['crop', t('Kırp')]];
    for (const [mode, label] of defs) {
      const b = document.createElement('button');
      b.className = 'pv-toolbar-btn';
      b.dataset.mode = mode;
      b.innerHTML = icon(mode, 14) + ' ' + label;
      b.title = label;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!project || !project.selectedClipId) return;
        if (mode === 'crop') enterCropMode(project.selectedClipId);
        else safeCall(onFitMode, project.selectedClipId, mode);
      });
      toolbarEl.appendChild(b);
    }
    bar.appendChild(toolbarEl);

    const fs = document.createElement('button');
    fs.className = 'pv-fs-btn';
    fs.title = t('Tam ekran (önizleme)');
    fs.innerHTML = icon('maximize', 16);
    fs.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!document.fullscreenElement) container.requestFullscreen().catch(() => {});
      else document.exitFullscreen().catch(() => {});
    });
    bar.appendChild(fs);

    // Preview monitor volume (left) — comfort while editing; export uses per-clip volume.
    const vol = document.createElement('div');
    vol.className = 'pv-vol';
    const vbtn = document.createElement('button');
    vbtn.className = 'pv-vol-btn';
    vbtn.title = t('Önizleme sesi');
    vbtn.innerHTML = icon('volume', 16);
    const vrange = document.createElement('input');
    vrange.className = 'pv-vol-range';
    vrange.type = 'range'; vrange.min = '0'; vrange.max = '1'; vrange.step = '0.01'; vrange.value = String(masterVolume);
    const setVol = (v) => { masterVolume = Math.max(0, Math.min(1, v)); vbtn.innerHTML = icon(masterVolume === 0 ? 'mute' : 'volume', 16); };
    vrange.addEventListener('input', (e) => { e.stopPropagation(); setVol(parseFloat(vrange.value)); });
    vbtn.addEventListener('click', (e) => { e.stopPropagation(); const nv = masterVolume > 0 ? 0 : 1; vrange.value = String(nv); setVol(nv); });
    vol.appendChild(vbtn); vol.appendChild(vrange);
    bar.appendChild(vol);
    return bar;
  }

  function updateToolbar(clip) {
    if (!toolbarEl) return;
    const show = !!clip && !cropState;       // hidden when nothing selected / playing / cropping
    toolbarEl.style.display = show ? 'flex' : 'none';
    if (!show) return;
    // Active state reflects the LAST applied framing:
    //  cropped → only Kırp; manual transform (move/zoom) → none; else → fit/fill.
    const cropped = clip.crop != null;
    const manual = !cropped && clip.transform != null;
    for (const btn of toolbarEl.querySelectorAll('.pv-toolbar-btn')) {
      if (btn.dataset.mode === 'crop') btn.classList.toggle('active', cropped);
      else btn.classList.toggle('active', !cropped && !manual && btn.dataset.mode === (clip.fitMode || 'fit'));
    }
  }

  function updateSelectionFrame(clip, trackIndex) {
    if (!clip) {
      if (frameEl) frameEl.remove();
      updateToolbar(null);
      return;
    }
    ensureFrameEl();

    // Always derive the frame position from normalizeTransform so that for
    // a null-transform (letterboxed) clip the frame hugs the actual video
    // rect rather than the full stage (which includes the black bars).
    const { w: sw, h: sh } = stageSize();
    const nt = normalizeTransform(clip);
    const aspect = contentAspect(clip);
    const boxW = nt.scale * sw;
    const boxH = boxW / aspect;
    const left = nt.x * sw;
    const top = nt.y * sh;

    // Only let the interior pad grab moves when the clip can actually be
    // repositioned — otherwise clicking the preview background still deselects.
    // Always allow grabbing the clip to move/zoom (any fit mode) — manual pan/zoom.
    if (movePadEl) movePadEl.style.pointerEvents = 'all';

    frameEl.style.left = left + 'px';
    frameEl.style.top = top + 'px';
    frameEl.style.width = boxW + 'px';
    frameEl.style.height = boxH + 'px';
    frameEl.style.zIndex = String(trackIndex + 100);

    if (!stage.contains(frameEl)) {
      stage.appendChild(frameEl);
    }

    updateToolbar(clip);
  }

  // ── Crop Mode ──────────────────────────────────────────────────────────────
  /**
   * Crop mode (Clipchamp-style):
   *   • The clip is shown UN-cropped (full source, letterboxed) inside the wrap box.
   *   • A crop frame sits over it. It starts at the full frame (or restores the
   *     existing crop). Drag a HANDLE to resize an edge/corner; drag the BODY to
   *     move the frame over the video (reposition the kept region). There is NO
   *     "draw a fresh box" mode — that caused the click-to-redraw frustration.
   *
   * All geometry is stored as FRACTIONS of the displayed video rect (frac = {x,y,w,h}
   * in 0..1). This makes the math immune to the view-zoom CSS transform: drag deltas
   * are divided by the video's ON-SCREEN size (which already carries viewZoom), so the
   * zoom factor cancels — no explicit ÷viewZoom, no coordinate drift, no giant boxes.
   * Because the source fills the video rect exactly, the frame fraction IS the source
   * crop fraction → maps 1:1 to clip.crop on apply.
   */
  function enterCropMode(clipId) {
    if (cropState) exitCropMode(false);

    const found = findClip(project, clipId);
    if (!found) return;
    const clip = found.clip;
    const entry = pool.get(clipId);
    if (!entry || !entry.wrap) return;

    if (frameEl) frameEl.remove();
    if (toolbarEl) toolbarEl.style.display = 'none';

    // Show the full uncropped source (letterbox/contain) so frame fractions map to source.
    const originalCrop = clip.crop ? { ...clip.crop } : null;
    const el = entry.el;
    el.style.position = 'absolute';
    el.style.left = '0'; el.style.top = '0';
    el.style.width = '100%'; el.style.height = '100%';
    el.style.objectFit = 'contain';

    // Take the clip out of its move/zoom transform for the duration of crop mode: give
    // the wrap the whole-source stage box so the frame and every handle stay reachable.
    // cropState is set below, so size the wrap here explicitly rather than via a render.
    const cropBox = cropStageBox(clip);
    entry.wrap.style.width = cropBox.width + 'px';
    entry.wrap.style.height = cropBox.height + 'px';
    entry.wrap.style.left = cropBox.left + 'px';
    entry.wrap.style.top = cropBox.top + 'px';
    entry.wrap._boxPx = { w: cropBox.width, h: cropBox.height };

    // Crop frame as fractions of the video rect. Full frame, or restore existing crop.
    const frac = originalCrop
      ? { x: originalCrop.x, y: originalCrop.y, w: originalCrop.w, h: originalCrop.h }
      : { x: 0, y: 0, w: 1, h: 1 };

    // Overlay (dim + frame + handles) — child of wrap so it scales with the view zoom.
    const overlay = document.createElement('div');
    overlay.className = 'pv-crop-overlay';
    entry.wrap.appendChild(overlay);

    const dimEls = [0, 1, 2, 3].map(() => {
      const d = document.createElement('div');
      d.className = 'pv-crop-dim';
      overlay.appendChild(d);
      return d;
    });

    const rectEl = document.createElement('div');
    rectEl.className = 'pv-crop-rect';
    overlay.appendChild(rectEl);

    const handleDefs = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
    const handleEls = handleDefs.map((dir) => {
      const h = document.createElement('div');
      h.className = `pv-crop-handle pv-crop-handle-${dir}`;
      h.dataset.dir = dir;
      rectEl.appendChild(h);
      return h;
    });

    // Confirm / cancel bar — appended to the (unscaled) stage wrap so it keeps normal
    // size + position regardless of the view-zoom CSS transform on the stage.
    const bar = document.createElement('div');
    bar.className = 'pv-crop-bar';
    const applyBtn = document.createElement('button');
    applyBtn.className = 'pv-crop-bar-btn pv-crop-apply';
    applyBtn.textContent = '✓';
    applyBtn.title = t('Apply crop');
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'pv-crop-bar-btn pv-crop-cancel';
    cancelBtn.textContent = '↶';
    cancelBtn.title = t('Cancel');
    bar.appendChild(applyBtn);
    bar.appendChild(cancelBtn);
    wrap.appendChild(bar);

    cropState = { clipId, overlay, rectEl, dimEls, handleEls, bar, frac };
    updateCropRect();

    const MINF = 0.05;       // smallest crop (5% of a side) — small enough for an icon
    let cropDrag = null;     // { type:'move'|'handle', dir, startX, startY, startFrac, vScreenW, vScreenH }

    // Video on-screen size = denominator for converting pixel deltas → fractions.
    // overlay fills the box, so o.width = boxW*viewZoom; the video is a known fraction
    // of the box. Both carry viewZoom → it cancels when we divide deltas by this.
    function videoScreenSize() {
      const o = overlay.getBoundingClientRect();
      const boxW = overlay.offsetWidth || o.width || 1;
      const boxH = overlay.offsetHeight || o.height || 1;
      const s = sourceSize(clip);
      const srcA = s.w / s.h;
      const boxA = boxW / boxH;
      let vwFrac, vhFrac;                                  // video size as fraction of box
      if (srcA > boxA) { vwFrac = 1; vhFrac = boxA / srcA; } else { vhFrac = 1; vwFrac = srcA / boxA; }
      return { w: o.width * vwFrac, h: o.height * vhFrac };
    }

    function beginDrag(type, dir, e) {
      e.preventDefault(); e.stopPropagation();
      const v = videoScreenSize();
      cropDrag = { type, dir, startX: e.clientX, startY: e.clientY, startFrac: { ...cropState.frac }, vScreenW: v.w, vScreenH: v.h };
    }
    const startMove = (e) => beginDrag('move', null, e);                       // body → move frame
    const startResize = (e) => beginDrag('handle', e.currentTarget.dataset.dir, e); // handle → resize

    function onMove(e) {
      if (!cropDrag || !cropState) return;
      const dfx = (e.clientX - cropDrag.startX) / cropDrag.vScreenW;
      const dfy = (e.clientY - cropDrag.startY) / cropDrag.vScreenH;
      const s = cropDrag.startFrac;

      if (cropDrag.type === 'move') {
        const x = Math.max(0, Math.min(1 - s.w, s.x + dfx));
        const y = Math.max(0, Math.min(1 - s.h, s.y + dfy));
        cropState.frac = { x, y, w: s.w, h: s.h };
        updateCropRect();
        return;
      }

      // handle resize
      let { x, y, w, h } = s;
      const dir = cropDrag.dir;
      if (dir.includes('n')) { const ny = Math.max(0, Math.min(s.y + s.h - MINF, s.y + dfy)); h = s.h + (s.y - ny); y = ny; }
      if (dir.includes('s')) { h = Math.max(MINF, Math.min(1 - s.y, s.h + dfy)); }
      if (dir.includes('w')) { const nx = Math.max(0, Math.min(s.x + s.w - MINF, s.x + dfx)); w = s.w + (s.x - nx); x = nx; }
      if (dir.includes('e')) { w = Math.max(MINF, Math.min(1 - s.x, s.w + dfx)); }
      x = Math.max(0, x); y = Math.max(0, y);
      w = Math.max(MINF, Math.min(w, 1 - x)); h = Math.max(MINF, Math.min(h, 1 - y));
      cropState.frac = { x, y, w, h };
      updateCropRect();
    }

    function onUp() { cropDrag = null; }

    rectEl.style.cursor = 'move';
    handleEls.forEach((h) => h.addEventListener('mousedown', startResize));
    rectEl.addEventListener('mousedown', startMove);
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);

    cropState._cleanup = () => {
      handleEls.forEach((h) => h.removeEventListener('mousedown', startResize));
      rectEl.removeEventListener('mousedown', startMove);
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };

    applyBtn.addEventListener('click', (e) => { e.stopPropagation(); applyCrop(); });
    cancelBtn.addEventListener('click', (e) => { e.stopPropagation(); exitCropMode(false); });
  }

  // Displayed video rect (letterbox) inside the wrap box, in box-LOCAL px
  // (offsetWidth/Height → view-zoom independent).
  function cropVideoRect() {
    const entry = pool.get(cropState.clipId);
    const found = findClip(project, cropState.clipId);
    const boxW = (entry && entry.wrap.offsetWidth) || 1;
    const boxH = (entry && entry.wrap.offsetHeight) || 1;
    const clip = found ? found.clip : null;
    // Same source-of-truth as the wrap box (live media intrinsic size, probe as fallback),
    // so the frame hugs the picture instead of a stale coded resolution.
    const src = clip ? sourceSize(clip) : { w: 16, h: 9 };
    const srcA = src.w / src.h;
    const boxA = boxW / boxH;
    let vW, vH;
    if (srcA > boxA) { vW = boxW; vH = boxW / srcA; } else { vH = boxH; vW = boxH * srcA; }
    return { boxW, boxH, vW, vH, vLeft: (boxW - vW) / 2, vTop: (boxH - vH) / 2 };
  }

  function updateCropRect() {
    if (!cropState) return;
    const { rectEl, dimEls: [dimTop, dimBottom, dimLeft, dimRight], frac, bar } = cropState;
    const { boxW, boxH, vW, vH, vLeft, vTop } = cropVideoRect();
    const x = vLeft + frac.x * vW, y = vTop + frac.y * vH, w = frac.w * vW, h = frac.h * vH;

    // Position crop rect
    rectEl.style.left = x + 'px';
    rectEl.style.top = y + 'px';
    rectEl.style.width = w + 'px';
    rectEl.style.height = h + 'px';

    // Dim areas (inside overlay which is absolute-inset 0 inside wrap)
    dimTop.style.left = '0';
    dimTop.style.top = '0';
    dimTop.style.width = '100%';
    dimTop.style.height = y + 'px';

    dimBottom.style.left = '0';
    dimBottom.style.top = (y + h) + 'px';
    dimBottom.style.width = '100%';
    dimBottom.style.height = Math.max(0, boxH - y - h) + 'px';

    dimLeft.style.left = '0';
    dimLeft.style.top = y + 'px';
    dimLeft.style.width = x + 'px';
    dimLeft.style.height = h + 'px';

    dimRight.style.left = (x + w) + 'px';
    dimRight.style.top = y + 'px';
    dimRight.style.width = Math.max(0, boxW - x - w) + 'px';
    dimRight.style.height = h + 'px';

    // Confirm/cancel bar: fixed bottom-centre of the stage so it's always on
    // screen and clickable (no longer follows the rect off-edge).
    bar.style.left = '50%';
    bar.style.top = 'auto';
    bar.style.bottom = '14px';
    bar.style.transform = 'translateX(-50%)';
  }

  function applyCrop() {
    if (!cropState) return;
    const { clipId, frac } = cropState;
    const MINF = 0.05;
    let cx = Math.max(0, Math.min(1 - MINF, frac.x));
    let cy = Math.max(0, Math.min(1 - MINF, frac.y));
    let cw = Math.max(MINF, Math.min(1 - cx, frac.w));
    let ch = Math.max(MINF, Math.min(1 - cy, frac.h));

    const savedId = clipId;
    exitCropMode(false);
    // Full frame (no shrink) → clear the crop instead of storing a 0,0,1,1 no-op.
    const isFull = cx <= 0.001 && cy <= 0.001 && cw >= 0.999 && ch >= 0.999;
    safeCall(onCrop, savedId, isFull ? null : { x: cx, y: cy, w: cw, h: ch });
  }

  function exitCropMode(apply) {
    if (!cropState) return;
    if (apply) { applyCrop(); return; }

    const { overlay, bar, _cleanup } = cropState;
    if (_cleanup) _cleanup();
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
    cropState = null;

    // Reset the view-zoom magnifier. A cropped clip's media element is already scaled
    // large (innerW / cropW); leaving the stage's view-zoom transform on top multiplies
    // it again → past the GPU texture limit → black frame + "GPU process exited (34)".
    if (viewZoom !== 1) { viewZoom = 1; viewOX = 0; viewOY = 0; applyViewTransform(); }

    // Re-render so media element gets correct crop style restored
    renderLayers(playhead);
  }

  // Re-fit the crop overlay after a window/panel resize. The crop is stored as
  // video-rect fractions, so they're already resolution-independent — just re-render
  // (updateCropRect recomputes the box-px geometry from the current video rect).
  function relayoutCrop() {
    if (!cropState) return;
    // The stage changed size, so the whole-source box crop mode gave the clip has to be
    // recomputed before the frame (which is expressed as fractions OF that box).
    const entry = pool.get(cropState.clipId);
    const found = findClip(project, cropState.clipId);
    if (entry && entry.wrap && found) {
      const b = cropStageBox(found.clip);
      entry.wrap.style.width = b.width + 'px';
      entry.wrap.style.height = b.height + 'px';
      entry.wrap.style.left = b.left + 'px';
      entry.wrap.style.top = b.top + 'px';
      entry.wrap._boxPx = { w: b.width, h: b.height };
    }
    updateCropRect();
  }

  // ── Alignment snapping + guides ──────────────────────────────────────────────
  // While dragging a clip in the preview, snap its edges/centre to the stage centre,
  // the stage edges, and to OTHER clips' edges/centres (so two clips line up). Magenta
  // guide lines flash where a snap lands; a faint centre cross frames the drag.
  const SNAP_PX = 7;            // snap pull radius, in stage-local px
  let guidesEl = null, gV = null, gH = null, gCV = null, gCH = null;

  function ensureGuides() {
    if (guidesEl) return;
    guidesEl = document.createElement('div');
    guidesEl.className = 'pv-guides';
    gCV = mkGuide('pv-guide pv-guide-center pv-guide-v');   // centre cross (faint)
    gCH = mkGuide('pv-guide pv-guide-center pv-guide-h');
    gV = mkGuide('pv-guide pv-guide-snap pv-guide-v');      // active snap lines (bright)
    gH = mkGuide('pv-guide pv-guide-snap pv-guide-h');
    guidesEl.append(gCV, gCH, gV, gH);
    stage.appendChild(guidesEl);
  }
  function mkGuide(cls) { const d = document.createElement('div'); d.className = cls; d.style.display = 'none'; return d; }

  // Show the faint centre cross for the duration of a move drag.
  function showFramingGuides(on) {
    if (on) ensureGuides();
    if (!guidesEl) return;
    const { w, h } = stageSize();
    if (gCV) { gCV.style.left = (w / 2) + 'px'; gCV.style.display = on ? 'block' : 'none'; }
    if (gCH) { gCH.style.top = (h / 2) + 'px'; gCH.style.display = on ? 'block' : 'none'; }
    if (!on) hideSnapGuides();
  }
  function hideSnapGuides() { if (gV) gV.style.display = 'none'; if (gH) gH.style.display = 'none'; }

  // Position the bright snap lines (stage-local px; null = hide that axis).
  function drawSnapGuides(xPx, yPx) {
    ensureGuides();
    if (xPx != null) { gV.style.left = xPx + 'px'; gV.style.display = 'block'; } else gV.style.display = 'none';
    if (yPx != null) { gH.style.top = yPx + 'px'; gH.style.display = 'block'; } else gH.style.display = 'none';
  }

  // Alignment targets in stage-local px: stage left/centre/right + top/middle/bottom,
  // plus every other visible clip's edges + centre. Shared by move + resize snapping.
  function alignTargetsPx(clipId) {
    const { w: sw, h: sh } = stageSize();
    const xs = [0, sw / 2, sw], ys = [0, sh / 2, sh];
    for (const { clip: oc, trackIndex } of activeClips(project, playhead)) {
      if (oc.id === clipId || oc.type === 'audio' || oc.type === 'text') continue;
      const tk = project.tracks[trackIndex];
      if (tk && tk.hidden) continue;
      const b = clipBox(oc);
      xs.push(b.left, b.left + b.boxW / 2, b.left + b.boxW);
      ys.push(b.top, b.top + b.boxH / 2, b.top + b.boxH);
    }
    return { xs, ys, sw, sh };
  }

  // ── Text clips (drawtext mirror) ─────────────────────────────────────────────
  function renderTextLayer(entry, clip, trackIndex) {
    const el = entry.el;
    if (!stage.contains(el)) stage.appendChild(el);
    const { w: sw, h: sh } = stageSize();
    el.textContent = clip.text || '';
    el.style.left = ((clip.cx == null ? 0.5 : clip.cx) * sw) + 'px';
    el.style.top = ((clip.cy == null ? 0.5 : clip.cy) * sh) + 'px';
    el.style.fontSize = ((clip.fontFrac || 0.1) * sh) + 'px';
    el.style.fontFamily = fontCss(clip.font);
    el.style.fontWeight = clip.bold ? '700' : '400';
    el.style.color = clip.color || '#ffffff';
    // Outline: em-relative stroke so it matches export's fontsize*outlineWidth border.
    const ow = clip.outlineWidth != null ? clip.outlineWidth : 0.05;
    el.style.webkitTextStroke = clip.outline ? `${ow}em ${clip.outlineColor || '#000000'}` : '0';
    el.style.paintOrder = 'stroke fill';
    el.style.opacity = String((clip.opacity == null ? 100 : clip.opacity) / 100);
    el.style.zIndex = String(trackIndex + 60);
    el.classList.toggle('sel', !playing && clip.id === project.selectedClipId);
  }

  function beginTextDrag(e, clipId) {
    e.preventDefault();
    e.stopPropagation();
    safeCall(onSelectClip, clipId);                 // click selects immediately
    const found = findClip(project, clipId);
    if (!found) return;
    const { w, h } = stageSize();
    dragState = {
      clipId, mode: 'textmove', started: false,
      startX: e.clientX, startY: e.clientY,
      startCx: found.clip.cx == null ? 0.5 : found.clip.cx,
      startCy: found.clip.cy == null ? 0.5 : found.clip.cy,
      stageW: w, stageH: h,
    };
  }

  // Snap a text clip's CENTRE to the stage centre/edges + other clips. Returns {cx,cy}.
  function snapTextCenter(clipId, cx, cy) {
    const { xs, ys, sw, sh } = alignTargetsPx(clipId);
    const px = cx * sw, py = cy * sh;
    let ox = px, gx = null, dX = SNAP_PX;
    for (const tg of xs) { const d = Math.abs(px - tg); if (d < dX) { dX = d; ox = tg; gx = tg; } }
    let oy = py, gy = null, dY = SNAP_PX;
    for (const tg of ys) { const d = Math.abs(py - tg); if (d < dY) { dY = d; oy = tg; gy = tg; } }
    drawSnapGuides(gx, gy);
    return { cx: ox / sw, cy: oy / sh };
  }

  // Snap normalized position (nx,ny) of a clip box (scale = normalized width) to the
  // nearest target within SNAP_PX. Returns the adjusted {x,y} + the guide line positions.
  function snapMove(clipId, nx, ny, scale) {
    const found = findClip(project, clipId);
    if (!found) return { x: nx, y: ny };
    const { xs, ys, sw, sh } = alignTargetsPx(clipId);
    const aspect = contentAspect(found.clip);
    const boxW = scale * sw, boxH = boxW / aspect;
    const lpx = nx * sw, tpx = ny * sh;            // box left/top in px

    let outLeft = lpx, gx = null, dX = SNAP_PX;    // snap left / centre-x / right edge
    for (const a of [{ p: lpx, o: 0 }, { p: lpx + boxW / 2, o: boxW / 2 }, { p: lpx + boxW, o: boxW }]) {
      for (const tg of xs) { const d = Math.abs(a.p - tg); if (d < dX) { dX = d; outLeft = tg - a.o; gx = tg; } }
    }
    let outTop = tpx, gy = null, dY = SNAP_PX;
    for (const a of [{ p: tpx, o: 0 }, { p: tpx + boxH / 2, o: boxH / 2 }, { p: tpx + boxH, o: boxH }]) {
      for (const tg of ys) { const d = Math.abs(a.p - tg); if (d < dY) { dY = d; outTop = tg - a.o; gy = tg; } }
    }

    drawSnapGuides(gx, gy);
    return { x: outLeft / sw, y: outTop / sh };
  }

  // ── Pointer Events (global) ────────────────────────────────────────────────
  function onMouseMove(e) {
    if (!dragState) return;
    // 4px threshold: a plain click on the clip shouldn't start a (no-op) drag
    if (!dragState.started) {
      if (Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY) < 4) return;
      dragState.started = true;
      safeCall(onDragStart);
      showFramingGuides(true);   // centre cross while moving OR resizing
    }
    const { clipId, mode, startX, startY, startTransform, stageW, stageH } = dragState;
    if (mode === 'textmove') {
      let cx = Math.max(0, Math.min(1, dragState.startCx + (e.clientX - startX) / (stageW * viewZoom)));
      let cy = Math.max(0, Math.min(1, dragState.startCy + (e.clientY - startY) / (stageH * viewZoom)));
      if (!e.altKey) { const s = snapTextCenter(clipId, cx, cy); cx = s.cx; cy = s.cy; } else hideSnapGuides();
      safeCall(onTextPreview, clipId, { cx, cy });
      return;
    }
    if (mode === 'textresize') {
      // Uniform scale: ratio of (pointer distance from text centre) now vs at drag start.
      // Centre (cx,cy) stays fixed → text grows/shrinks symmetrically. fontFrac only.
      const cur = Math.hypot(e.clientX - dragState.centerX, e.clientY - dragState.centerY);
      const ratio = dragState.startDist > 0 ? cur / dragState.startDist : 1;
      const newFontFrac = Math.max(0.02, Math.min(1.0, dragState.startFontFrac * ratio));
      safeCall(onTextPreview, clipId, { fontFrac: newFontFrac });
      return;
    }
    if (mode === 'move') {
      const dx = (e.clientX - startX) / (stageW * viewZoom);   // screen→local (÷viewZoom) → normalized
      const dy = (e.clientY - startY) / ((stageH || stageW) * viewZoom);
      // symmetric, scale-aware pan limits so the clip moves freely in ALL
      // directions (was capped at +0.5 → cropped/zoomed clips only went up/left).
      const lim = (startTransform.scale || 1) + 0.5;
      let newX = Math.max(-lim, Math.min(lim, startTransform.x + dx));
      let newY = Math.max(-lim, Math.min(lim, startTransform.y + dy));
      // Snap to stage centre/edges + other clips (unless Alt held → free move).
      if (!e.altKey) { const s = snapMove(clipId, newX, newY, startTransform.scale); newX = s.x; newY = s.y; }
      else hideSnapGuides();
      safeCall(onTransformPreview, clipId, { x: newX, y: newY, scale: startTransform.scale });
    } else if (mode === 'resize') {
      const { anchor, anchorX, anchorY, aspect } = dragState;
      // Pointer position in stage-relative px
      const stageRect = stage.getBoundingClientRect();
      const pxX = (e.clientX - stageRect.left) / viewZoom;   // → stage-local px
      const pxY = (e.clientY - stageRect.top) / viewZoom;
      // Box width = horizontal distance from anchor to pointer (sign depends on side).
      let boxW = anchor.includes('e') ? anchorX - pxX : pxX - anchorX;
      // Snap the moving corner to align targets. Aspect is locked, so pick the SINGLE
      // closest snap (the corner's X → width, or its Y → height → width) — snapping both
      // would over-constrain. Drives the box width; the other edge follows the aspect.
      let gxPx = null, gyPx = null;
      if (!e.altKey) {
        const { xs, ys } = alignTargetsPx(clipId);
        let best = SNAP_PX;
        for (const tg of xs) { const d = Math.abs(pxX - tg); if (d < best) { best = d; boxW = Math.abs(tg - anchorX); gxPx = tg; gyPx = null; } }
        for (const tg of ys) { const d = Math.abs(pxY - tg); if (d < best) { best = d; boxW = Math.abs(tg - anchorY) * aspect; gyPx = tg; gxPx = null; } }
      }
      boxW = Math.max(0.05 * stageW, Math.min(MAX_SCALE * stageW, boxW));
      const newBoxH = boxW / aspect;
      // new left/top so the anchor corner stays fixed
      const newLeft = anchor.includes('e') ? anchorX - boxW : anchorX;
      const newTop = anchor.includes('s') ? anchorY - newBoxH : anchorY;
      drawSnapGuides(gxPx, gyPx);
      const newScale = boxW / stageW;
      const newX = newLeft / stageW;
      const newY = newTop / (stageH || stageW);
      safeCall(onTransformPreview, clipId, { x: newX, y: newY, scale: newScale });
    }
  }

  function onMouseUp() {
    if (!dragState) return;
    const started = dragState.started;
    const mode = dragState.mode;
    dragState = null;
    showFramingGuides(false);                     // clear centre cross + snap lines
    if (!started) return;
    if (mode === 'textmove') { safeCall(onTextCommit); return; }   // text div's own click swallows the trailing click
    if (mode === 'textresize') {                  // corner-handle uniform scale → commit fontFrac
      suppressClick = true; setTimeout(() => { suppressClick = false; }, 60);
      safeCall(onTextCommit);
      return;
    }
    suppressClick = true;                         // a drag just ended — ignore the trailing click
    setTimeout(() => { suppressClick = false; }, 60);
    safeCall(onDragEnd);
  }

  document.addEventListener('mousemove', onMouseMove);
  document.addEventListener('mouseup', onMouseUp);

  // ── RAF Loop ───────────────────────────────────────────────────────────────
  function rafLoop(now) {
    if (!playing) return;
    const dt = lastNow ? Math.min((now - lastNow) / 1000, 0.1) : 0;
    lastNow = now;
    playhead += dt;
    const reg = loopMode ? loopRegion() : { start: 0, end: project ? timelineEnd(project) : 0 };
    if (playhead >= reg.end) {
      if (loopMode && reg.end > reg.start + 0.05) {
        playhead = reg.start;                 // wrap → keep playing (syncVideo re-seeks)
        renderLayers(playhead, now);
        notify(playhead);
        rafId = requestAnimationFrame(rafLoop);
        return;
      }
      playhead = reg.end;
      playing = false;
      for (const entry of pool.values()) {
        if (entry.type === 'video' || entry.type === 'audio') entry.el.pause();
      }
      renderLayers(playhead);
      notify(playhead);
      return;
    }
    renderLayers(playhead, now);
    notify(playhead);
    rafId = requestAnimationFrame(rafLoop);
  }

  // ── Public API ─────────────────────────────────────────────────────────────
  function play() {
    if (!project) return;
    const reg = loopMode ? loopRegion() : { start: 0, end: timelineEnd(project) };
    if (reg.end === 0) return;
    if (playhead >= reg.end - 0.05 || playhead < reg.start) playhead = reg.start;
    playing = true;
    lastNow = 0;
    renderLayers(playhead);
    rafId = requestAnimationFrame(rafLoop);
  }
  function setLoop(on) { loopMode = !!on; }

  function pause() {
    playing = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    for (const entry of pool.values()) {
      if (entry.type === 'video' || entry.type === 'audio') entry.el.pause();
    }
    renderLayers(playhead); // restore the selection frame/toolbar that were hidden while playing
  }

  function seek(t) {
    const end = project ? timelineEnd(project) : 0;
    playhead = Math.max(0, Math.min(t, end));
    renderLayers(playhead);
    notify(playhead);
  }

  function setProject(p) {
    project = p;
    stageAspect = parseAspect(p && p.outputRatio);
    fitStage();
    if (p) {
      const allIds = new Set();
      for (const track of p.tracks) for (const c of track.clips) allIds.add(c.id);
      for (const [id, entry] of pool.entries()) {
        if (!allIds.has(id)) {
          if (entry.wrap) entry.wrap.remove();
          else entry.el.remove();
          pool.delete(id);
        }
      }
    } else {
      for (const entry of pool.values()) {
        if (entry.wrap) entry.wrap.remove();
        else entry.el.remove();
      }
      pool.clear();
    }
    renderLayers(playhead);
  }

  // ── Stage fit (contain output aspect within the wrap) ───────────────────────
  function parseAspect(r) {
    if (!r) return 16 / 9;
    const m = String(r).split(/[:/]/).map(Number);
    return (m[0] > 0 && m[1] > 0) ? m[0] / m[1] : 16 / 9;
  }
  function fitStage() {
    const pad = 22;
    const w0 = (wrap.clientWidth || 0) - pad * 2;
    const h0 = (wrap.clientHeight || 0) - pad * 2;
    if (w0 <= 4 || h0 <= 4) return;
    let w = w0, h = w / stageAspect;
    if (h > h0) { h = h0; w = h * stageAspect; }
    stage.style.width = Math.floor(w) + 'px';
    stage.style.height = Math.floor(h) + 'px';
    renderLayers(playhead);
    if (cropState) relayoutCrop();   // keep the crop overlay aligned after a resize
  }
  const _stageRO = new ResizeObserver(() => fitStage());
  _stageRO.observe(wrap);
  fitStage();

  function onTime(cb) { timeListeners.push(cb); }

  function setLiveVolume(clipId, v) {
    const entry = pool.get(clipId);
    if (entry && entry.el) entry.el.volume = Math.min(1, v);
  }

  function setLiveRate(clipId, r) {
    const entry = pool.get(clipId);
    if (entry && entry.el && entry.el.playbackRate !== undefined) entry.el.playbackRate = r;
  }

  // Live color/opacity while a panel slider is dragged — apply to the pooled
  // element directly so the panel never re-renders mid-drag (would kill the drag).
  function setLiveColor(clipId, colorPatch) {
    const entry = pool.get(clipId);
    if (entry && entry.el) { const f = cssColorFilter(colorPatch); entry.el.style.filter = f; entry.el._lastFilter = f; }
  }
  function setLiveOpacity(clipId, opPct) {
    const entry = pool.get(clipId);
    if (entry && entry.wrap) { const o = (opPct == null ? 100 : opPct) / 100; entry.wrap.style.opacity = o < 1 ? String(o) : ''; }
  }
  // Live text-clip edits while a panel control is dragged/typed — apply to the pooled
  // div directly so the panel doesn't re-render mid-typing (would drop focus/cursor).
  function setLiveText(clipId, patch) {
    const entry = pool.get(clipId);
    if (!entry || entry.type !== 'text') return;
    const el = entry.el;
    if (patch.text != null) el.textContent = patch.text;
    if (patch.color) el.style.color = patch.color;
    if (patch.font) el.style.fontFamily = fontCss(patch.font);
    if (patch.bold != null) el.style.fontWeight = patch.bold ? '700' : '400';
    if (patch.fontFrac != null) { const { h } = stageSize(); el.style.fontSize = (patch.fontFrac * h) + 'px'; }
    // Outline is a single -webkit-text-stroke shorthand → merge the patch with the
    // clip's current outline fields so a partial change (just colour, just width) keeps
    // the others. em-relative, mirroring the export's fontsize*outlineWidth border.
    if (patch.outline != null || patch.outlineColor != null || patch.outlineWidth != null) {
      const found = findClip(project, clipId);
      const c = (found && found.clip) || {};
      const on = patch.outline != null ? patch.outline : c.outline;
      const col = patch.outlineColor != null ? patch.outlineColor : (c.outlineColor || '#000000');
      const ow = patch.outlineWidth != null ? patch.outlineWidth : (c.outlineWidth != null ? c.outlineWidth : 0.05);
      el.style.webkitTextStroke = on ? `${ow}em ${col}` : '0';
      el.style.paintOrder = 'stroke fill';
    }
  }

  return { play, pause, seek, setProject, onTime, setLiveVolume, setLiveRate, setLiveColor, setLiveOpacity, setLiveText, relabel, setLoop, enterCrop: (id) => enterCropMode(id), get playing() { return playing; } };
}
