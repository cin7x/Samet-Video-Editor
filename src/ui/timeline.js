import { effectiveDuration, clipEnd } from '../model/clip.js';
import { timelineEnd, clampGroupDelta, selectionSpan } from '../model/project.js';
import { timeToX, xToTime, snapClipStart, snapValue, clipWidth, handleWidth, filmstripTileIndices,
         gapButtonFits, snapTargets, contentWidth, isSpanVisible, zoomToSpan, needsDenserStrip,
         sliderToZoom, zoomToSlider, ZOOM_SLIDER_STEPS } from './timeline-geometry.js';
import { icon } from './icons.js';
import { t } from './i18n.js';

const DEFAULT_PX_PER_SEC = 28;
// 0.5 px/sec floor lets a long capture fit fully on screen (the old floor of 6
// kept a 6-min clip ~2200px wide → wider than the viewport, couldn't fit). At
// 0.5, a 1-hour timeline fits in ~1800px.
const MIN_PX = 0.5;
// 600 px/sec ceiling (was 240): a 0.12s clip is 29px at 240 — too small to trim
// comfortably even after zoom-to-selection. Safe now that filmstrips are
// virtualised, so a wide timeline no longer means thousands of <img> nodes.
const MAX_PX = 600;
// Filmstrip tile width. Frames are laid out as fixed-width tiles across the clip
// body (~16:9 against the 46px clip height) instead of being flex-stretched, so a
// clip trimmed down to one available frame repeats it rather than blowing it up.
const FILM_TILE_W = 82;
const PLAYHEAD_FPS = 30;
const NEW_BAND_PX = 14; // px band above/below lanes for new-track drop
const TAIL_PX = 240;    // scroll room past the last clip — px, so it does not grow with zoom

function clampZoom(v) { return Math.max(MIN_PX, Math.min(MAX_PX, v)); }

function fmtTime(t) {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  const f = Math.floor((t % 1) * PLAYHEAD_FPS);
  return `${m}:${String(s).padStart(2, '0')}.${String(f).padStart(2, '0')}`;
}

// mm:ss:ff timecode for the toolbar pill (matches the redesign — 00:06:06)
function fmtTC(t) {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  const f = Math.floor((t % 1) * PLAYHEAD_FPS);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(f).padStart(2, '0')}`;
}

// file:// filmstrip frames are immutable per path. Cache one decoded <img> per path and
// hand out clones so a full timeline rebuild (or zoom) never re-fetches/re-decodes them.
const _filmImgCache = new Map();   // absPath -> HTMLImageElement (decoded master)
function filmImg(absPath) {
  const src = 'file:///' + absPath.replace(/\\/g, '/');
  let master = _filmImgCache.get(absPath);
  if (!master) {
    master = document.createElement('img');
    master.src = src;
    master.className = 'tl2-film-frame';
    master.draggable = false;
    _filmImgCache.set(absPath, master);
  }
  const node = master.cloneNode(true);   // clone reuses the cached/decoded resource
  node.className = 'tl2-film-frame';
  node.draggable = false;
  return node;
}

// ── filmstrip virtualisation ────────────────────────────────────────────────
// Only clips near the visible scroll window get their frames built. Tile count now
// follows clip WIDTH, so at high zoom a long timeline would otherwise create
// thousands of <img> nodes — and rebuild all of them on every zoom step.
const FILM_MARGIN_PX = 600;   // pre-fill this far outside the viewport
// Lazy density upgrade: import samples the WHOLE source (10 frames), so a clip cut
// out of a long capture owns only one or two of them and its tiles repeat once you
// zoom in. Extra frames for that clip's window are fetched only when it is on
// screen AND the repetition is actually visible — import cost stays untouched.
const WIN_MAX_FRAMES = 12;      // per clip window
const WIN_MAX_INFLIGHT = 2;     // never more than this many ffmpeg passes at once
const WIN_DEBOUNCE_MS = 400;    // settle after the zoom/scroll gesture

function mkEl(tag, cls, attrs) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (attrs) Object.assign(el, attrs);
  return el;
}

function guard(fn) {
  return fn ? fn : () => {};
}

// Window a clip's full-source waveform peaks to its [inSec,outSec] span, then
// resample to `nbars` (max within each bucket) for the timeline bar render.
function sliceWaveform(clip, nbars) {
  const wf = clip.waveform || [];
  if (!wf.length || nbars <= 0) return [];
  const dur = clip.durationSec || clip.outSec || 0;
  let lo = 0, hi = wf.length;
  if (dur > 0) {
    lo = Math.floor(((clip.inSec || 0) / dur) * wf.length);
    hi = Math.ceil(((clip.outSec || dur) / dur) * wf.length);
  }
  lo = Math.max(0, Math.min(lo, wf.length - 1));
  hi = Math.max(lo + 1, Math.min(hi, wf.length));
  const win = wf.slice(lo, hi);
  const out = [];
  for (let i = 0; i < nbars; i++) {
    const a = Math.floor((i / nbars) * win.length);
    const b = Math.max(a + 1, Math.floor(((i + 1) / nbars) * win.length));
    let m = 0;
    for (let j = a; j < b && j < win.length; j++) if (win[j] > m) m = win[j];
    out.push(m);
  }
  return out;
}

// Derive track labels (V1/V2… for video, A1/A2… for audio). tracks[0] = bottom.
function computeTrackLabels(tracks) {
  let v = 0, a = 0;
  return tracks.map((tr) => {
    const isAudio = tr.clips.length > 0 && tr.clips.every((c) => c.type === 'audio');
    return isAudio ? 'A' + (++a) : 'V' + (++v);
  });
}

export function createTimeline(container, handlers = {}) {
  let pxPerSec = DEFAULT_PX_PER_SEC;
  let phEl = null;           // playhead DOM element (cheap update target)
  let tcLabel = null;        // timecode label element (cheap update target)
  let lastProject = null;
  let lastMeta = { playhead: 0, isPlaying: false, total: 0 };
  // stash for drag handlers
  let currentPlayhead = 0;
  let lanesWrapEl = null;    // reference to current lanes wrapper for drag geometry
  let dropLineEl = null;     // "+" horizontal drop line for new-track drops
  let dropMarkEl = null;     // vertical insertion marker for same-track drops
  let draggingClipId = null;
  let hoverLineEl = null, hoverTipEl = null, hoverThumbEl = null;  // hover-scrub overlay
  let tool = 'select';       // 'select' | 'blade' — blade cuts a clip at the click point
  let snapEnabled = true;    // magnet on/off (gates all snapping)
  let loopOn = false;        // loop playback (selected clip / whole timeline)
  let markers = [];          // ephemeral marker times (sec) — guide flags, not saved
  let scrollElRef = null;    // persistent scroll wrapper (kept alive across zoom)
  let contentElRef = null;   // current content div (rebuilt on zoom, ref for drop math)
  let gutterLabelsInner = null;  // gutter labels inner (scroll-synced)
  let zoomLabel = null;      // zoom % readout element
  let _zoomRaf = null;       // coalesce applyZoom rebuilds to <=1 per frame
  let filmSlots = [];        // { el, clip, left, w, filled } — rebuilt with the content
  let _filmRaf = null;       // coalesce scroll-driven filmstrip refills to <=1 per frame
  const _winStrip = new Map();   // clip window key -> denser frames[] (session only, never in the project)
  const _winPending = new Set();
  let _winTimer = null;
  let _dragSnap = null;      // hoisted snap targets for the bin-drop dragover gesture

  // ---------- drop indicators (bin → timeline) ----------
  function clearDropIndicators() {
    if (dropLineEl && dropLineEl.parentNode) dropLineEl.parentNode.removeChild(dropLineEl);
    if (dropMarkEl && dropMarkEl.parentNode) dropMarkEl.parentNode.removeChild(dropMarkEl);
    dropLineEl = null;
    dropMarkEl = null;
    if (lanesWrapEl) { const b = lanesWrapEl.querySelector('.tl2-empty-box'); if (b) b.classList.remove('drag-over'); }
  }

  function showDropLine(contentEl, targetY, startSec) {
    clearDropIndicators();
    const line = mkEl('div', 'tl2-dropline');
    line.style.top = targetY + 'px';
    line.style.left = timeToX(startSec, pxPerSec) + 'px';
    line.style.right = '0';
    const badge = mkEl('span', 'tl2-dropline-badge');
    badge.textContent = '+';
    line.appendChild(badge);
    contentEl.appendChild(line);
    dropLineEl = line;
  }

  function showDropMark(contentEl, startSec, laneTop, laneHeight) {
    clearDropIndicators();
    const mark = mkEl('div', 'tl2-dropmark');
    mark.style.left = timeToX(startSec, pxPerSec) + 'px';
    mark.style.top = laneTop + 'px';
    mark.style.height = laneHeight + 'px';
    contentEl.appendChild(mark);
    dropMarkEl = mark;
  }

  // ---------- filmstrip virtualisation ----------
  // Window key for the lazy density cache. Two clips cut from the same source with
  // the same in/out share frames.
  function winKey(clip) {
    return `${clip.sourcePath}|${(clip.inSec || 0).toFixed(3)}|${(clip.outSec || 0).toFixed(3)}`;
  }
  // The denser window strip if we have one (it already spans exactly [in,out], so it
  // maps 1:1 across the clip), otherwise the import-time source strip.
  function stripSourceFor(clip) {
    const win = _winStrip.get(winKey(clip));
    return win ? { filmstrip: win, durationSec: 1, inSec: 0, outSec: 1 } : clip;
  }

  function fillFilmSlot(slot) {
    if (slot.filled) return;
    const source = stripSourceFor(slot.clip);
    const tiles = filmstripTileIndices(source, slot.w, FILM_TILE_W);
    const tw = tiles.length ? slot.w / tiles.length : slot.w;   // spread rounding over the body
    const frag = document.createDocumentFragment();
    for (const i of tiles) {
      const im = filmImg(source.filmstrip[i]);
      im.style.width = tw + 'px';
      frag.appendChild(im);
    }
    slot.el.appendChild(frag);
    slot.filled = true;
  }
  function clearFilmSlot(slot) {
    if (!slot.filled) return;
    slot.el.textContent = '';
    slot.filled = false;
  }
  // Fill what is on screen, drop what scrolled away. Reads scrollLeft/clientWidth
  // once, then pure px math — no per-clip getBoundingClientRect.
  function refreshFilmstrips() {
    const sc = scrollElRef;
    if (!sc || !filmSlots.length) return;
    const sl = sc.scrollLeft, vw = sc.clientWidth;
    for (const slot of filmSlots) {
      if (isSpanVisible(slot.left, slot.w, sl, vw, FILM_MARGIN_PX)) fillFilmSlot(slot);
      else clearFilmSlot(slot);
    }
    scheduleStripUpgrade();
  }

  // Ask for denser frames for the clips actually on screen whose tiles repeat.
  // Debounced so a zoom/scroll gesture fires one round, not one per frame, and
  // capped so we never have more than WIN_MAX_INFLIGHT ffmpeg passes running.
  function scheduleStripUpgrade() {
    if (!handlers.onNeedFrames) return;
    if (_winTimer) clearTimeout(_winTimer);
    _winTimer = setTimeout(runStripUpgrade, WIN_DEBOUNCE_MS);
  }
  function runStripUpgrade() {
    _winTimer = null;
    const sc = scrollElRef;
    if (!sc || !handlers.onNeedFrames) return;
    const sl = sc.scrollLeft, vw = sc.clientWidth;
    for (const slot of filmSlots) {
      if (_winPending.size >= WIN_MAX_INFLIGHT) break;
      const clip = slot.clip;
      if (!clip.sourcePath) continue;
      if (!isSpanVisible(slot.left, slot.w, sl, vw, 0)) continue;      // strictly on screen
      const key = winKey(clip);
      if (_winStrip.has(key) || _winPending.has(key)) continue;
      if (!needsDenserStrip(clip, slot.w, FILM_TILE_W)) continue;
      const n = Math.min(WIN_MAX_FRAMES, Math.ceil(slot.w / FILM_TILE_W));
      _winPending.add(key);
      Promise.resolve(handlers.onNeedFrames(clip, n))
        .then((frames) => {
          if (!Array.isArray(frames) || frames.length < 2) return;
          _winStrip.set(key, frames);
          for (const s of filmSlots) if (winKey(s.clip) === key) clearFilmSlot(s);
          refreshFilmstrips();
        })
        .catch(() => { /* denser frames are cosmetic — keep the coarse strip */ })
        .finally(() => { _winPending.delete(key); });
    }
  }
  function scheduleFilmRefresh() {
    if (_filmRaf) return;
    _filmRaf = requestAnimationFrame(() => { _filmRaf = null; refreshFilmstrips(); });
  }

  // ---------- zoom ----------
  function getZoom() { return pxPerSec; }
  function zoomPct() { return Math.round((pxPerSec / DEFAULT_PX_PER_SEC) * 100); }
  function updateZoomLabel() { if (zoomLabel) zoomLabel.textContent = zoomPct() + '%'; }

  // Full re-render (rebuilds toolbar too → slider + % synced). Used by zoom
  // buttons / fit / wheel.
  function setZoom(v) {
    pxPerSec = clampZoom(v);
    if (lastProject) render(lastProject, lastMeta);
  }

  // Light zoom for the slider drag: rebuild ONLY the scroll content, keeping the
  // toolbar (and the slider element being dragged) alive so the drag stays smooth.
  function applyZoom(v) {
    pxPerSec = clampZoom(v);
    updateZoomLabel();
    if (!scrollElRef || !lastProject) return;
    if (_zoomRaf) cancelAnimationFrame(_zoomRaf);
    _zoomRaf = requestAnimationFrame(() => {
      _zoomRaf = null;
      if (!scrollElRef || !lastProject) return;
      const sl = scrollElRef.scrollLeft, st = scrollElRef.scrollTop;
      scrollElRef.innerHTML = '';
      scrollElRef.appendChild(buildContent(lastProject, currentPlayhead, lastMeta.total));
      scrollElRef.scrollLeft = sl; scrollElRef.scrollTop = st;
      if (gutterLabelsInner) gutterLabelsInner.style.transform = `translateY(${-st}px)`;
      refreshFilmstrips();
    });
  }

  // ---------- snap targets from project (excluding clip with given id) ----------
  function buildSnapTargets(project, excludeId) {
    if (!snapEnabled) return [];                 // magnet off → nothing snaps
    // 0, the playhead, every other clip's edges, and the user's markers.
    return snapTargets(project, excludeId, { playhead: currentPlayhead, markers });
  }

  // ---------- resize handle (A) ----------
  function buildResizeHandle(tlContainer) {
    const handle = mkEl('div', 'tl2-resize-handle');
    const grip = mkEl('div', 'tl2-resize-grip');
    handle.appendChild(grip);
    handle.setAttribute('title', 'Drag to resize timeline');

    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      document.body.classList.add('tl-resizing');

      const MIN_H = 120;
      // Near-unrestricted: drag almost full height (preview keeps a sliver; its
      // overflow is clipped so it never overlaps the timeline).
      const MAX_H = Math.max(MIN_H, window.innerHeight - 90);

      const onMouseMove = (ev) => {
        const newH = Math.max(MIN_H, Math.min(MAX_H, window.innerHeight - ev.clientY));
        tlContainer.style.height = newH + 'px';
      };

      const onMouseUp = () => {
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', onMouseUp);
        document.body.classList.remove('tl-resizing');
      };

      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', onMouseUp);
    });

    return handle;
  }

  // ---------- fit-to-window zoom ----------
  function fitZoom() {
    const sc = container.querySelector('.tl2-scroll');
    const total = lastProject ? timelineEnd(lastProject) : 0;
    if (!sc || total <= 0) return;
    const avail = sc.clientWidth - 24;          // small right margin
    setZoom(avail / total);
  }

  // Zoom the selection to fill the viewport. A clip a few frames long is a couple
  // of px wide at timeline zoom — this is how you get at it to trim it.
  const SEL_ZOOM_PAD = 80;
  function zoomToSelection() {
    const sc = scrollElRef || container.querySelector('.tl2-scroll');
    const span = lastProject ? selectionSpan(lastProject) : null;
    if (!sc || !span) return;
    const { pxPerSec: p, scrollLeft } = zoomToSpan(span.start, span.end, sc.clientWidth, SEL_ZOOM_PAD, MIN_PX, MAX_PX);
    setZoom(p);                                   // full re-render (toolbar % + slider)
    const sc2 = scrollElRef || container.querySelector('.tl2-scroll');
    if (sc2) { sc2.scrollLeft = scrollLeft; refreshFilmstrips(); }
  }

  // ---------- toolbar (3-zone modern editor bar) ----------
  function icBtn(name, title, onClick, opts = {}) {
    const b = mkEl('button', 'tlbar-ic' + (opts.danger ? ' danger' : ''), { title });
    b.innerHTML = icon(name, 16);
    b.dataset.ic = name;   // stable icon id for selector-based lookups (i18n-proof)
    if (opts.disabled) b.disabled = true;
    b.addEventListener('click', (e) => { e.stopPropagation(); if (!b.disabled) onClick(); });
    return b;
  }
  function divider() { return mkEl('span', 'tlbar-div'); }

  function buildTransport(meta) {
    const selId = lastProject ? lastProject.selectedClipId : null;
    const hasSel = !!selId;
    const bar = mkEl('div', 'tlbar');

    // ── LEFT zone ──────────────────────────────────────────────
    const left = mkEl('div', 'tlbar-zone left');

    const histGroup = mkEl('div', 'tlbar-group');
    histGroup.appendChild(icBtn('undo', t('Geri al  (Ctrl+Z)'), () => guard(handlers.onUndo)()));
    histGroup.appendChild(icBtn('redo', t('Yinele  (Ctrl+Shift+Z)'), () => guard(handlers.onRedo)()));
    left.appendChild(histGroup);
    left.appendChild(divider());

    // select / blade tool segment
    const seg = mkEl('div', 'tlseg');
    const segSelect = mkEl('button', tool === 'select' ? 'on' : '', { title: t('Seçim aracı  (V)') });
    segSelect.innerHTML = icon('cursor', 15);
    segSelect.addEventListener('click', (e) => { e.stopPropagation(); setTool('select'); });
    const segBlade = mkEl('button', tool === 'blade' ? 'on' : '', { title: t('Bıçak — tıklayıp kes') });
    segBlade.innerHTML = icon('blade', 15);
    segBlade.addEventListener('click', (e) => { e.stopPropagation(); setTool('blade'); });
    seg.appendChild(segSelect);
    seg.appendChild(segBlade);
    left.appendChild(seg);

    // snap toggle
    const snapBtn = mkEl('button', 'tlbar-toggle' + (snapEnabled ? ' on' : ''), { title: t('Mıknatıs / yapışma  (S)') });
    snapBtn.innerHTML = icon('magnet', 16);
    snapBtn.addEventListener('click', (e) => { e.stopPropagation(); setSnap(!snapEnabled); });
    left.appendChild(snapBtn);
    left.appendChild(divider());

    const editGroup = mkEl('div', 'tlbar-group');
    const txtBtn = mkEl('button', 'tlbar-ic tlbar-addtext', { title: t('Yazı ekle') });
    txtBtn.innerHTML = '<b>T</b>';
    txtBtn.addEventListener('click', (e) => { e.stopPropagation(); guard(handlers.onAddText)(); });
    editGroup.appendChild(txtBtn);
    editGroup.appendChild(icBtn('duplicate', t('Çoğalt'), () => guard(handlers.onDuplicate)(selId), { disabled: !hasSel }));
    editGroup.appendChild(icBtn('trash', t('Sil'), () => guard(handlers.onDelete)(selId), { danger: true, disabled: !hasSel }));
    left.appendChild(editGroup);

    // ── CENTER zone ────────────────────────────────────────────
    const center = mkEl('div', 'tlbar-zone center');
    center.appendChild(icBtn('skipStart', t('Başa'), () => guard(handlers.onSeekStart)()));
    center.appendChild(icBtn('chevronLeft', t('1 kare geri  (←)'), () => guard(handlers.onFrameBack)()));
    const btnPlay = mkEl('button', 'tl-play', { title: t('Oynat / Duraklat  (Boşluk)') });
    btnPlay.innerHTML = icon(meta.isPlaying ? 'pause' : 'play', 15);
    btnPlay.addEventListener('click', (e) => { e.stopPropagation(); guard(handlers.onPlayPause)(); });
    center.appendChild(btnPlay);
    center.appendChild(icBtn('chevronRight', t('1 kare ileri  (→)'), () => guard(handlers.onFrameFwd)()));
    center.appendChild(icBtn('skipEnd', t('Sona'), () => guard(handlers.onSeekEnd)()));
    const loopBtn = mkEl('button', 'tlbar-ic' + (loopOn ? ' on' : ''), { title: t('Döngü (seçili klip / tümü)') });
    loopBtn.innerHTML = icon('loop', 16);
    loopBtn.addEventListener('click', (e) => { e.stopPropagation(); loopOn = !loopOn; guard(handlers.onLoop)(loopOn); render(lastProject, lastMeta); });
    center.appendChild(loopBtn);

    const tc = mkEl('div', 'tlbar-tc mono');
    tc.innerHTML = `<span class="cur">${fmtTC(meta.playhead)}</span><span class="sep">/</span><span class="total">${fmtTC(meta.total)}</span>`;
    tcLabel = tc;
    center.appendChild(tc);

    // ── RIGHT zone ─────────────────────────────────────────────
    const right = mkEl('div', 'tlbar-zone right');
    right.appendChild(icBtn('marker', t('İşaretçi ekle  (M)'), () => addMarker()));
    right.appendChild(divider());

    const zoomWrap = mkEl('div', 'tlbar-zoom');
    zoomWrap.appendChild(icBtn('zoomOut', t('Uzaklaş'), () => setZoom(getZoom() * 0.8)));
    // Exponential position (see sliderToZoom): equal travel = equal zoom ratio, so
    // the everyday range is not crushed into the left tenth of the track.
    const slider = mkEl('input', 'zoomslider', { type: 'range', min: 0, max: ZOOM_SLIDER_STEPS, step: 1, value: zoomToSlider(pxPerSec, MIN_PX, MAX_PX) });
    slider.title = t('Yakınlaştırma');
    // Live, smooth drag: applyZoom rebuilds only the content, never the slider itself.
    slider.addEventListener('input', (e) => applyZoom(sliderToZoom(parseFloat(e.target.value), MIN_PX, MAX_PX)));
    slider.addEventListener('mousedown', (e) => e.stopPropagation());
    zoomWrap.appendChild(slider);
    zoomWrap.appendChild(icBtn('zoomIn', t('Yakınlaş'), () => setZoom(getZoom() * 1.25)));
    const pct = mkEl('span', 'tlbar-zoompct mono');
    pct.textContent = zoomPct() + '%';
    pct.title = t('Yakınlaştırma oranı');
    zoomLabel = pct;
    zoomWrap.appendChild(pct);
    zoomWrap.appendChild(icBtn('fitWidth', t('Pencereye sığdır  (Shift+Z)'), () => fitZoom()));
    zoomWrap.appendChild(icBtn('fitSelection', t('Seçime yakınlaş  (Z)'), () => zoomToSelection()));
    right.appendChild(zoomWrap);

    bar.appendChild(left);
    bar.appendChild(center);
    bar.appendChild(right);
    return bar;
  }

  // tool / snap / marker state setters (re-render to reflect UI + behavior)
  function setTool(next) { tool = next; if (lastProject) render(lastProject, lastMeta); }
  function setSnap(next) { snapEnabled = !!next; if (lastProject) render(lastProject, lastMeta); }
  function toggleSnap() { setSnap(!snapEnabled); }
  function addMarker() {
    markers.push(+currentPlayhead.toFixed(3));
    if (lastProject) render(lastProject, lastMeta);
  }

  // ---------- ruler ----------
  function buildRuler(totalSecs, contentEl) {
    const ruler = mkEl('div', 'tl2-ruler');

    // Subtle aurora gradient baseline accent
    const baseline = mkEl('div', 'tl2-ruler-baseline');
    ruler.appendChild(baseline);

    // choose label step so major labels are >= 60px apart
    const steps = [1, 2, 5, 10, 30, 60];
    const step = steps.find((s) => s * pxPerSec >= 60) || 60;
    const end = Math.ceil(totalSecs + 4);

    // Minor tick subdivisions (4 between majors)
    const minorCount = 4;
    const minorStep = step / minorCount;

    // Draw minor ticks first (behind major)
    for (let t = 0; t <= end; t += minorStep) {
      // Skip positions that coincide with a major tick
      if (Math.abs(t % step) < 0.0001 || Math.abs((t % step) - step) < 0.0001) continue;
      const minor = mkEl('div', 'tl2-ruler-minor');
      minor.style.left = timeToX(t, pxPerSec) + 'px';
      ruler.appendChild(minor);
    }

    // Draw major ticks (line + label)
    for (let t = 0; t <= end; t += step) {
      const major = mkEl('div', 'tl2-ruler-major');
      major.style.left = timeToX(t, pxPerSec) + 'px';

      const line = mkEl('div', 'tl2-ruler-major-line');
      major.appendChild(line);

      const lbl = mkEl('div', 'tl2-ruler-major-label');
      const m = Math.floor(t / 60);
      const s = t % 60;
      lbl.textContent = `${m}:${String(s).padStart(2, '0')}`;
      major.appendChild(lbl);

      ruler.appendChild(major);
    }

    ruler.addEventListener('mousedown', (e) => { guard(handlers.onDeselect)(); beginScrub(e, contentEl); });
    return ruler;
  }

  // ---------- clip filmstrip ----------
  function buildClipInner(clip, w, left) {
    // Text clips: a labelled block (no media) with a "T" badge + the text content.
    if (clip.type === 'text') {
      const d = mkEl('div', 'tl2-text-block');
      const badge = mkEl('span', 'tl2-text-badge'); badge.textContent = 'T';
      const lbl = mkEl('span', 'tl2-text-label'); lbl.textContent = clip.text || t('Yazı');
      d.appendChild(badge); d.appendChild(lbl);
      return d;
    }
    // Audio clips: real waveform bars (computed from PCM) windowed to the clip span.
    if (clip.type === 'audio') {
      if (clip.waveform && clip.waveform.length) {
        const nbars = Math.max(8, Math.round(w / 3));
        const wave = mkEl('div', 'tl2-wave');
        sliceWaveform(clip, nbars).forEach((h) => {
          const bar = mkEl('i');
          bar.style.height = Math.max(7, Math.round(h * 86)) + '%';
          wave.appendChild(bar);
        });
        return wave;
      }
      // fallback (waveform not computed yet): aurora-tinted block + music icon
      const audioDiv = mkEl('div', 'tl2-audio-block');
      const iconSpan = mkEl('span', 'tl2-audio-icon');
      iconSpan.innerHTML = icon('music', 16);
      audioDiv.appendChild(iconSpan);
      return audioDiv;
    }

    // filmstrip row (video / image)
    const filmDiv = mkEl('div', 'tl2-filmstrip');
    if (clip.filmstrip && clip.filmstrip.length) {
      // frames are filled in by refreshFilmstrips() once this clip is on screen
      filmSlots.push({ el: filmDiv, clip, left, w, filled: false });
    } else if (clip.thumbnailPath) {
      filmDiv.style.backgroundImage = `url(file:///${clip.thumbnailPath.replace(/\\/g, '/')})`;
      filmDiv.classList.add('tl2-filmstrip-single');
    } else {
      filmDiv.classList.add('tl2-filmstrip-empty');
    }
    return filmDiv;
  }

  // Resolve drop target from the ACTUAL lane element rects (robust to vertical centering).
  // Returns 'new-top' | 'new-bottom' | trackIndex(number). Visual top lane = highest track index.
  function resolveDropTarget(clientY, lanesWrap) {
    if (!lanesWrap) return 0;
    const lanes = [...lanesWrap.querySelectorAll('.tl2-lane')];
    if (!lanes.length) return 'new-top';
    const firstTop = lanes[0].getBoundingClientRect().top;                 // top visual = highest track index
    const lastBottom = lanes[lanes.length - 1].getBoundingClientRect().bottom; // bottom visual = track 0
    if (clientY < firstTop) return 'new-top';
    if (clientY > lastBottom) return 'new-bottom';
    for (let vi = 0; vi < lanes.length; vi++) {
      const r = lanes[vi].getBoundingClientRect();
      if (clientY >= r.top && clientY <= r.bottom) return lanes.length - 1 - vi;
    }
    return 0; // in a gap between lanes — fallback to bottom track
  }

  // ---------- clip drag-move ----------
  function beginClipMove(e, clip, clipEl, contentEl) {
    e.preventDefault();
    e.stopPropagation();

    const contentRect = contentEl.getBoundingClientRect();
    const clipRect = clipEl.getBoundingClientRect();
    const grabOffset = e.clientX - clipRect.left; // px from clip left edge to pointer

    const project = lastProject;
    const dur = effectiveDuration(clip);
    const threshold = 10 / pxPerSec;
    const snapTargets = buildSnapTargets(project, clip.id);

    guard(handlers.onDragStart)();
    document.body.classList.add('dragging');
    draggingClipId = clip.id;

    // Group move: if the dragged clip is part of a multi-selection, slide ALL selected
    // clips together (horizontal only), stopping at the first non-selected obstacle.
    const groupIds = (project.selectedClipIds || []).length > 1 && project.selectedClipIds.includes(clip.id) ? [...project.selectedClipIds] : null;
    const groupEls = groupIds ? [...lanesWrapEl.querySelectorAll('.tl2-clip')].filter((el) => groupIds.includes(el.dataset.clipId)) : [];
    const origStart = clip.startSec;
    let groupDelta = 0;
    let groupTrackDelta = 0;
    if (!groupIds) clipEl.classList.add('tl2-clip-dragging');
    // Cache lane geometry once per drag (re-read only if a re-render swaps lanesWrapEl).
    let _laneCache = null;
    const laneGeom = () => {
      if (_laneCache && _laneCache.wrap === lanesWrapEl) return _laneCache;
      const lanes = [...lanesWrapEl.querySelectorAll('.tl2-lane')];
      const rects = lanes.map((l) => l.getBoundingClientRect());
      const step = rects.length > 1 ? Math.abs(rects[1].top - rects[0].top) : 0;
      _laneCache = { wrap: lanesWrapEl, lanes, rects, step };
      return _laneCache;
    };

    // Vertical group move: original track index of each selected clip + the dragged
    // one, so we can shift the whole group up/down by whole tracks (clamped to range).
    const trackOf = new Map();
    if (groupIds) project.tracks.forEach((t, ti) => t.clips.forEach((c) => { if (groupIds.includes(c.id)) trackOf.set(c.id, ti); }));
    const draggedOrigTrack = trackOf.get(clip.id) ?? 0;
    const selMinTrack = groupIds && trackOf.size ? Math.min(...trackOf.values()) : 0;
    const selMaxTrack = groupIds && trackOf.size ? Math.max(...trackOf.values()) : 0;

    // Track the last resolved drop target and snapped start for commit on mouseup
    let dragTarget = null;
    let dragStart = null;

    // ghost overlay (persistent across re-renders)
    let ghost = null;

    const updateGhost = (snappedStart, trackTarget) => {
      // remove old ghost
      if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
      ghost = null;

      // Show a ghost band indicator for new-track targets only.
      // For existing tracks we rely on live re-render as primary preview.
      if (trackTarget === 'new-top' || trackTarget === 'new-bottom') {
        // Re-acquire lanesWrapEl each time — re-renders replace the DOM element
        const lanesEl = lanesWrapEl;
        if (!lanesEl) return;
        ghost = mkEl('div', 'tl2-newband');
        ghost.style.left = timeToX(snappedStart, pxPerSec) + 'px';
        ghost.style.width = clipWidth(dur, pxPerSec) + 'px';
        const badge = mkEl('span', 'tl2-newband-badge');
        badge.textContent = '+';
        ghost.appendChild(badge);
        if (trackTarget === 'new-top') {
          ghost.style.top = '0';
          ghost.classList.add('tl2-newband-top');
        } else {
          ghost.style.bottom = '0';
          ghost.classList.add('tl2-newband-bottom');
        }
        lanesEl.appendChild(ghost);
      }
    };

    // ---------- auto-scroll (Bug 2) ----------
    let autoScrollRafId = null;

    const EDGE_ZONE = 28;   // px from edge that triggers scroll
    const MAX_SPEED = 12;   // px/frame max scroll speed

    const stopAutoScroll = () => {
      if (autoScrollRafId !== null) {
        cancelAnimationFrame(autoScrollRafId);
        autoScrollRafId = null;
      }
    };

    // Current pointer position tracked for the RAF loop
    let ptrX = e.clientX;
    let ptrY = e.clientY;

    const autoScrollTick = () => {
      // Re-acquire the scroll element each tick — re-renders replace it
      const scrollEl = document.querySelector('.tl2-scroll');
      if (!scrollEl) { autoScrollRafId = null; return; }

      const sr = scrollEl.getBoundingClientRect();
      let needsNextFrame = false;

      // Vertical auto-scroll
      const distTop = ptrY - sr.top;
      const distBottom = sr.bottom - ptrY;
      if (distTop < EDGE_ZONE && distTop >= 0) {
        const speed = Math.round(MAX_SPEED * (1 - distTop / EDGE_ZONE));
        scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop - speed);
        needsNextFrame = true;
      } else if (distBottom < EDGE_ZONE && distBottom >= 0) {
        const speed = Math.round(MAX_SPEED * (1 - distBottom / EDGE_ZONE));
        scrollEl.scrollTop = scrollEl.scrollTop + speed;
        needsNextFrame = true;
      }

      // Horizontal auto-scroll
      const distLeft = ptrX - sr.left;
      const distRight = sr.right - ptrX;
      if (distLeft < EDGE_ZONE && distLeft >= 0) {
        const speed = Math.round(MAX_SPEED * (1 - distLeft / EDGE_ZONE));
        scrollEl.scrollLeft = Math.max(0, scrollEl.scrollLeft - speed);
        needsNextFrame = true;
      } else if (distRight < EDGE_ZONE && distRight >= 0) {
        const speed = Math.round(MAX_SPEED * (1 - distRight / EDGE_ZONE));
        scrollEl.scrollLeft = scrollEl.scrollLeft + speed;
        needsNextFrame = true;
      }

      if (needsNextFrame) {
        autoScrollRafId = requestAnimationFrame(autoScrollTick);
      } else {
        autoScrollRafId = null;
      }
    };

    const startOrKeepAutoScroll = () => {
      if (autoScrollRafId === null) {
        autoScrollRafId = requestAnimationFrame(autoScrollTick);
      }
    };

    const onMouseMove = (ev) => {
      ptrX = ev.clientX;
      ptrY = ev.clientY;

      if (groupIds) {
        // Live group slide — clamped delta (stops at obstacle), translate every selected el.
        const cr = (contentElRef || contentEl).getBoundingClientRect();
        const desired = xToTime((ev.clientX - grabOffset) - cr.left, pxPerSec);
        const snapped = snapClipStart(desired, dur, snapTargets, threshold);
        groupDelta = clampGroupDelta(project, groupIds, snapped - origStart);
        const dxPx = groupDelta * pxPerSec;

        // Vertical: shift the whole group by whole tracks toward the pointer's lane.
        let dyPx = 0;
        const tgt = resolveDropTarget(ev.clientY, lanesWrapEl);
        if (typeof tgt === 'number') {
          const n = project.tracks.length;
          groupTrackDelta = Math.max(-selMinTrack, Math.min(n - 1 - selMaxTrack, tgt - draggedOrigTrack));
          const g = laneGeom();
          if (g.lanes.length > 1 && groupTrackDelta !== 0) {
            dyPx = -groupTrackDelta * g.step;   // higher track index = visually higher (up)
          }
        } else {
          groupTrackDelta = 0;
        }
        groupEls.forEach((el) => { el.style.transform = `translate(${dxPx}px, ${dyPx}px)`; });
        startOrKeepAutoScroll();
        return;
      }

      const desiredStart = xToTime((ev.clientX - grabOffset) - contentRect.left, pxPerSec);
      const snapped = snapClipStart(desiredStart, dur, snapTargets, threshold);

      const trackTarget = resolveDropTarget(ev.clientY, lanesWrapEl);

      // Always remember the last target and start position for the drop
      dragTarget = trackTarget;
      dragStart = snapped;

      updateGhost(snapped, trackTarget);

      if (trackTarget === 'new-top' || trackTarget === 'new-bottom') {
        // Do NOT call onMovePreview for new-track targets — the renderer would
        // add a track live every frame, causing the flicker bug.
        // The ghost band above is the only visual feedback needed.
      } else {
        // Existing track: live move preview
        guard(handlers.onMovePreview)(clip.id, trackTarget, snapped);
      }

      // Kick off auto-scroll if the pointer is near an edge
      startOrKeepAutoScroll();
    };

    const onMouseUp = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      stopAutoScroll();
      document.body.classList.remove('dragging');
      if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
      ghost = null;
      draggingClipId = null;
      if (groupIds) {
        groupEls.forEach((el) => { el.style.transform = ''; });   // re-render repositions
        guard(handlers.onGroupMove)(groupIds, groupDelta, groupTrackDelta);
        return;
      }
      // Commit: pass final target + start so renderer can create new track exactly once on drop
      guard(handlers.onDragEnd)(clip.id, dragTarget, dragStart);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }

  // ---------- resize handle drag ----------
  function beginResize(e, clip, edge, contentEl) {
    e.preventDefault();
    e.stopPropagation();

    const contentRect = contentEl.getBoundingClientRect();
    const project = lastProject;
    const threshold = 10 / pxPerSec;
    const snapTargets = buildSnapTargets(project, clip.id);

    guard(handlers.onDragStart)();
    document.body.classList.add('dragging');

    // ---------- auto-scroll for resize drag (Bug 2) ----------
    let autoScrollRafId = null;
    const EDGE_ZONE = 28;
    const MAX_SPEED = 12;
    let ptrX = e.clientX;
    let ptrY = e.clientY;

    const stopAutoScroll = () => {
      if (autoScrollRafId !== null) { cancelAnimationFrame(autoScrollRafId); autoScrollRafId = null; }
    };

    const autoScrollTick = () => {
      const scrollEl = document.querySelector('.tl2-scroll');
      if (!scrollEl) { autoScrollRafId = null; return; }
      const sr = scrollEl.getBoundingClientRect();
      let needsNextFrame = false;
      const distTop = ptrY - sr.top;
      const distBottom = sr.bottom - ptrY;
      if (distTop < EDGE_ZONE && distTop >= 0) { scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop - Math.round(MAX_SPEED * (1 - distTop / EDGE_ZONE))); needsNextFrame = true; }
      else if (distBottom < EDGE_ZONE && distBottom >= 0) { scrollEl.scrollTop = scrollEl.scrollTop + Math.round(MAX_SPEED * (1 - distBottom / EDGE_ZONE)); needsNextFrame = true; }
      const distLeft = ptrX - sr.left;
      const distRight = sr.right - ptrX;
      if (distLeft < EDGE_ZONE && distLeft >= 0) { scrollEl.scrollLeft = Math.max(0, scrollEl.scrollLeft - Math.round(MAX_SPEED * (1 - distLeft / EDGE_ZONE))); needsNextFrame = true; }
      else if (distRight < EDGE_ZONE && distRight >= 0) { scrollEl.scrollLeft = scrollEl.scrollLeft + Math.round(MAX_SPEED * (1 - distRight / EDGE_ZONE)); needsNextFrame = true; }
      autoScrollRafId = needsNextFrame ? requestAnimationFrame(autoScrollTick) : null;
    };

    const onMouseMove = (ev) => {
      ptrX = ev.clientX;
      ptrY = ev.clientY;
      const rawSec = xToTime(ev.clientX - contentRect.left, pxPerSec);
      const snapped = snapValue(rawSec, snapTargets, threshold);
      guard(handlers.onResizePreview)(clip.id, edge, snapped);
      if (autoScrollRafId === null) autoScrollRafId = requestAnimationFrame(autoScrollTick);
    };

    const onMouseUp = () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      stopAutoScroll();
      document.body.classList.remove('dragging');
      // Commit the live resize — pass null target so renderer uses the else branch
      guard(handlers.onDragEnd)(clip.id, null, null);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  }

  // ---------- lanes ----------
  function buildLanes(project, contentEl) {
    const lanesWrap = mkEl('div', 'tl2-lanes');
    lanesWrapEl = lanesWrap;

    // Empty state (no clips on any track): a glow-border "breathe" invite box.
    // Dropping media anywhere still creates the track/clip (scrollEl drop handler).
    if (project.tracks.every((tr) => tr.clips.length === 0)) {
      const empty = mkEl('div', 'tl2-empty');
      empty.innerHTML = `
        <div class="tl2-empty-box">
          ${icon('import', 16)}
          <span>${t('Medya öğesini sürükleyip buraya bırakın')}</span>
        </div>`;
      lanesWrap.appendChild(empty);
      return lanesWrap;
    }

    // Find previous contiguous clip on the same track.
    function findPrevContiguous(clips, clip) {
      const sorted = [...clips].sort((a, b) => a.startSec - b.startSec);
      const idx = sorted.findIndex((c) => c.id === clip.id);
      if (idx <= 0) return null;
      const prev = sorted[idx - 1];
      const prevEnd = prev.startSec + effectiveDuration(prev);
      if (Math.abs(prevEnd - clip.startSec) <= 0.02) return prev;
      return null;
    }

    // Render tracks in REVERSE order so highest-index track appears at top visually
    const tracksDesc = [...project.tracks].reverse();

    tracksDesc.forEach((track) => {
      const lane = mkEl('div', 'tl2-lane' + (track.hidden ? ' is-hidden' : ''));
      // Empty-space scrub is handled by a single catch-all on contentEl (see
      // buildContent) so it also covers the area below/between lanes, not just lanes.

      track.clips.forEach((clip) => {
        const dur = effectiveDuration(clip);
        const w = clipWidth(dur, pxPerSec);
        const left = timeToX(clip.startSec, pxPerSec);
        const isSel = clip.id === project.selectedClipId || (project.selectedClipIds && project.selectedClipIds.includes(clip.id));

        const isAudio = clip.type === 'audio';
        const isDragging = clip.id === draggingClipId;
        // A clip whose source file is not on this machine (a project opened elsewhere).
        // Without the marker it draws as a named but empty box — the filmstrip ffmpeg
        // fails silently — and the first real signal is the export refusing to run.
        const isMissing = !!clip.missing;
        const clipEl = mkEl('div', 'tl2-clip' + (isSel ? ' tl2-clip-sel' : '') + (isAudio ? ' audio' : '') + (isDragging ? ' tl2-clip-dragging' : '') + (isMissing ? ' tl2-clip-missing' : ''));
        clipEl.dataset.clipId = clip.id;
        clipEl.style.left = left + 'px';
        clipEl.style.width = w + 'px';
        if (isMissing) clipEl.title = t('Kaynak dosya bulunamadı') + ': ' + (clip.sourcePath || '');

        // filmstrip / background
        clipEl.appendChild(buildClipInner(clip, w, left));

        // name label
        const nameLbl = mkEl('div', 'tl2-clip-name');
        nameLbl.textContent = (isMissing ? '⚠ ' : '') + (clip.name || '');
        clipEl.appendChild(nameLbl);

        // mute + trash buttons — only on clips wide enough that they don't
        // cover the whole body (zoom in to bring them back on tiny clips)
        if (w >= 56) {
          const muteBtn = mkEl('button', 'tl2-clip-mute');
          muteBtn.innerHTML = icon(clip.muted ? 'mute' : 'volume', 12);
          muteBtn.title = clip.muted ? 'Unmute' : 'Mute';
          muteBtn.addEventListener('mousedown', (e) => e.stopPropagation());
          muteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            guard(handlers.onMute)(clip.id);
          });
          clipEl.appendChild(muteBtn);
          // (No per-clip trash button — delete via Del key, right-click menu, or the
          // properties panel. Too many delete affordances otherwise.)
        }

        // Resize/trim handles on BOTH edges — always present (revealed on hover or
        // selection via CSS) so any clip edge can be trimmed/extended without first
        // clicking to select. Left edge reclaims earlier source; right edge later.
        // hw === 0 -> clip too narrow for handles: no trim affordance at all, so the
        // whole body stays clickable (select / move). Zoom in to trim it.
        const hw = handleWidth(w);
        if (hw > 0) {
          const lh = mkEl('div', 'tl2-handle left');
          lh.style.width = hw + 'px';
          lh.addEventListener('mousedown', (e) => { e.stopPropagation(); if (track.locked) return; beginResize(e, clip, 'left', contentEl); });
          clipEl.appendChild(lh);
          const rh = mkEl('div', 'tl2-handle right');
          rh.style.width = hw + 'px';
          rh.addEventListener('mousedown', (e) => { e.stopPropagation(); if (track.locked) return; beginResize(e, clip, 'right', contentEl); });
          clipEl.appendChild(rh);
        }

        // (Transition UI removed per request — fade/slide/dissolve etc. The model
        //  field clip.transitionIn + the export path + onSetTransition handler
        //  remain intact so the UI can be re-added later without rework.)

        // hover-scrub: line + timecode + mini-thumbnail
        clipEl.addEventListener('mousemove', (e) => showHover(e, clip, clipEl, contentEl));
        clipEl.addEventListener('mouseleave', hideHover);

        // click to select + move the playhead to the clicked point (so the preview
        // shows the frame you clicked). Not during drag / blade tool.
        clipEl.addEventListener('click', (e) => {
          if (tool === 'blade') return;            // blade cuts on mousedown, never selects
          // move focus off any media-bin item so the Delete shortcut targets this
          // timeline clip (not the still-focused bin item).
          const a = document.activeElement;
          if (a && a.classList && a.classList.contains('mb-item')) a.blur();
          // Select only — never move the playhead when clicking a clip. Ctrl = toggle
          // add/remove, Shift = contiguous range from the anchor (Windows-style).
          guard(handlers.onSelect)(clip.id, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
        });

        // right-click → select this clip, then open the context menu at the cursor
        clipEl.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          guard(handlers.onSelect)(clip.id);
          guard(handlers.onContextMenu)(clip.id, e.clientX, e.clientY);
        });

        // drag-move on clip body — but only after the pointer moves >4px, so a
        // plain click falls through to the click handler (select) instead of dragging.
        clipEl.addEventListener('mousedown', (e) => {
          if (e.button !== 0) return;
          if (e.ctrlKey || e.metaKey || e.shiftKey) return;   // multi-select modifier → let click toggle, no drag
          if (track.locked) return;   // locked track → no move / trim / blade (click still selects)
          // Blade tool: cut this clip at the click point (handles still trim — they
          // stopPropagation so we never reach here for an edge grab).
          if (tool === 'blade') {
            e.preventDefault(); e.stopPropagation();
            const rect = contentEl.getBoundingClientRect();
            let cutT = Math.max(0, xToTime(e.clientX - rect.left, pxPerSec));
            // snap the cut to the playhead / clip edges so it lands exactly there
            // ([] when magnet off → raw cut). buildSnapTargets includes the playhead.
            cutT = snapValue(cutT, buildSnapTargets(lastProject, null), 10 / pxPerSec);
            guard(handlers.onBladeCut)(clip.id, cutT);
            return;
          }
          const sx = e.clientX, sy = e.clientY;
          const pre = (ev) => {
            if (Math.abs(ev.clientX - sx) > 4 || Math.abs(ev.clientY - sy) > 4) {
              window.removeEventListener('mousemove', pre);
              window.removeEventListener('mouseup', preUp);
              beginClipMove(e, clip, clipEl, contentEl);   // start real drag, using the original mousedown for grab offset
            }
          };
          const preUp = () => {
            window.removeEventListener('mousemove', pre);
            window.removeEventListener('mouseup', preUp);
          };
          window.addEventListener('mousemove', pre);
          window.addEventListener('mouseup', preUp);
        });

        lane.appendChild(clipEl);
      });

      // ── gap-delete affordances (leading gap + gaps between clips) ──
      const gsorted = [...track.clips].sort((a, b) => a.startSec - b.startSec);
      const gaps = [];
      if (gsorted.length) {
        if (gsorted[0].startSec > 0.05) gaps.push([0, gsorted[0].startSec, gsorted[0].id]);
        for (let gi = 1; gi < gsorted.length; gi++) {
          const pe = gsorted[gi - 1].startSec + effectiveDuration(gsorted[gi - 1]);
          if (gsorted[gi].startSec - pe > 0.05) gaps.push([pe, gsorted[gi].startSec, gsorted[gi].id]);
        }
      }
      for (const [gs, ge, rightId] of gaps) {
        const gw = (ge - gs) * pxPerSec;
        const gapEl = mkEl('div', 'tl2-gap');
        gapEl.style.left = timeToX(gs, pxPerSec) + 'px';
        gapEl.style.width = gw + 'px';
        // The pill is a fixed 26px circle: on a narrower gap it would hang over the
        // clips on both sides. Show the striped gap only — zoom in to reach the button.
        if (gapButtonFits(gw)) {
          const gbtn = mkEl('button', 'tl2-gap-btn', { title: t('Bu aralığı silin') });
          gbtn.innerHTML = icon('trash', 13);  // fixed icon-only pill — no width change, no layout shift
          gbtn.addEventListener('mousedown', (e) => e.stopPropagation());
          gbtn.addEventListener('click', (e) => { e.stopPropagation(); guard(handlers.onCloseGap)(rightId); });
          gapEl.appendChild(gbtn);
        }
        lane.appendChild(gapEl);
      }

      lanesWrap.appendChild(lane);
    });

    return lanesWrap;
  }

  // ---------- playhead ----------
  function buildPlayhead(t) {
    const ph = mkEl('div', 'tl2-playhead');
    ph.style.left = timeToX(t, pxPerSec) + 'px';
    ph.setAttribute('aria-hidden', 'true');
    return ph;
  }

  // ---------- scrub ----------
  function beginScrub(e, contentEl) {
    e.preventDefault();
    // Use the LIVE content element: the caller runs onDeselect() first, which
    // re-renders and detaches the captured `contentEl` (its rect would be 0 → the
    // scrub time = absolute screen X / pxPerSec → playhead jumps far away).
    const live = contentElRef || contentEl;
    const rect = live.getBoundingClientRect();
    const toTime = (clientX) => Math.max(0, xToTime(clientX - rect.left, pxPerSec));
    let lastT = toTime(e.clientX);

    const apply = (clientX) => {
      lastT = toTime(clientX);
      if (phEl) phEl.style.left = timeToX(lastT, pxPerSec) + 'px';
      updateTimecodeLabel(lastT);
      guard(handlers.onScrub)(lastT);
    };

    apply(e.clientX);

    const move = (ev) => apply(ev.clientX);
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('scrubbing');
      guard(handlers.onSeek)(lastT);
    };
    document.body.classList.add('scrubbing');
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  // ---------- marquee (Ctrl+drag rubber-band select) ----------
  function beginMarquee(e, contentEl) {
    e.preventDefault();
    const live = contentElRef || contentEl;
    const cRect = live.getBoundingClientRect();
    const startX = e.clientX, startY = e.clientY;
    const box = mkEl('div', 'tl2-marquee');
    live.appendChild(box);
    const draw = (ev) => {
      const x1 = Math.min(startX, ev.clientX) - cRect.left, x2 = Math.max(startX, ev.clientX) - cRect.left;
      const y1 = Math.min(startY, ev.clientY) - cRect.top, y2 = Math.max(startY, ev.clientY) - cRect.top;
      box.style.left = x1 + 'px'; box.style.top = y1 + 'px';
      box.style.width = (x2 - x1) + 'px'; box.style.height = (y2 - y1) + 'px';
    };
    draw(e);
    const up = (ev) => {
      window.removeEventListener('mousemove', draw);
      window.removeEventListener('mouseup', up);
      const t1 = xToTime(Math.min(startX, ev.clientX) - cRect.left, pxPerSec);
      const t2 = xToTime(Math.max(startX, ev.clientX) - cRect.left, pxPerSec);
      const yTop = Math.min(startY, ev.clientY), yBot = Math.max(startY, ev.clientY);
      box.remove();
      if (!lastProject || !lanesWrapEl) return;
      const lanes = [...lanesWrapEl.querySelectorAll('.tl2-lane')];
      const numTracks = lastProject.tracks.length;
      const covered = new Set();
      lanes.forEach((laneEl, vi) => {
        const r = laneEl.getBoundingClientRect();
        if (r.bottom >= yTop && r.top <= yBot) covered.add(numTracks - 1 - vi);   // visual top = highest track
      });
      const ids = [];
      lastProject.tracks.forEach((track, ti) => {
        if (!covered.has(ti)) return;
        track.clips.forEach((c) => { if (c.startSec < t2 && clipEnd(c) > t1) ids.push(c.id); });
      });
      guard(handlers.onSelectRange)(ids);
    };
    window.addEventListener('mousemove', draw);
    window.addEventListener('mouseup', up);
  }

  // ---------- hover-scrub ----------
  function showHover(e, clip, clipEl, contentEl) {
    if (draggingClipId) { hideHover(); return; }
    if (!hoverLineEl) return;
    const contentRect = contentEl.getBoundingClientRect();
    const x = e.clientX - contentRect.left;
    const dur = effectiveDuration(clip);
    const clipLeft = timeToX(clip.startSec, pxPerSec);
    const clipW = clipWidth(dur, pxPerSec);
    const r = Math.min(1, Math.max(0, (x - clipLeft) / clipW));
    const t = clip.startSec + r * dur;
    const RULER = 30;
    const laneEl = clipEl.closest('.tl2-lane');
    const laneTop = laneEl ? laneEl.offsetTop : 0;

    hoverLineEl.style.display = 'block';
    hoverLineEl.style.left = x + 'px';

    const hasFilm = clip.type !== 'audio' && clip.filmstrip && clip.filmstrip.length;
    if (!hasFilm) {
      hoverThumbEl.style.display = 'none';
      hoverTipEl.style.display = 'block';
      hoverTipEl.textContent = fmtTime(t);
      hoverTipEl.style.left = x + 'px';
      hoverTipEl.style.top = (RULER + laneTop + 4) + 'px';
      return;
    }
    hoverTipEl.style.display = 'none';
    const n = clip.filmstrip.length;
    // filmstrip spans the FULL source [0,durationSec]; map the trimmed-window
    // fraction r → source fraction so the thumbnail matches the cursor/timecode.
    const srcDur = clip.durationSec || clip.outSec || 1;
    const inF = (clip.inSec || 0) / srcDur;
    const outF = (clip.outSec || srcDur) / srcDur;
    const srcFrac = inF + r * (outF - inF);
    const idx = Math.min(n - 1, Math.max(0, Math.round(srcFrac * (n - 1))));
    const frame = clip.filmstrip[idx];
    hoverThumbEl.querySelector('.tl2-hoverthumb-frame').style.backgroundImage =
      `url(file:///${String(frame).replace(/\\/g, '/')})`;
    hoverThumbEl.querySelector('.tl2-hoverthumb-tc').textContent = fmtTime(t);
    hoverThumbEl.style.display = 'block';
    const THUMB_H = 61;
    let top = RULER + laneTop - THUMB_H - 8;
    if (top < 0) top = RULER + laneTop + (laneEl ? laneEl.offsetHeight : 56) + 8;
    hoverThumbEl.style.left = Math.max(54, x) + 'px';
    hoverThumbEl.style.top = top + 'px';
  }
  function hideHover() {
    if (hoverLineEl) hoverLineEl.style.display = 'none';
    if (hoverTipEl) hoverTipEl.style.display = 'none';
    if (hoverThumbEl) hoverThumbEl.style.display = 'none';
  }

  // ---------- cheap setPlayhead ----------
  function setPlayhead(t) {
    currentPlayhead = t;
    if (phEl) phEl.style.left = timeToX(t, pxPerSec) + 'px';
    updateTimecodeLabel(t);
    // keep lastMeta in sync for re-renders
    lastMeta = { ...lastMeta, playhead: t };
  }

  function updateTimecodeLabel(t) {
    if (!tcLabel) return;
    const cur = tcLabel.querySelector('.cur');
    const total = tcLabel.querySelector('.total');
    if (cur) cur.textContent = fmtTC(t); else tcLabel.textContent = fmtTC(t) + ' / ' + fmtTC(lastMeta.total);
    if (total) total.textContent = fmtTC(lastMeta.total);
  }

  // ---------- scroll content (ruler + lanes + playhead + markers + hover) ----------
  // Extracted so a zoom slider drag can rebuild ONLY this (keeping the toolbar /
  // dragged slider alive). Updates phEl / hover refs / lanesWrapEl / contentElRef.
  function buildContent(project, playhead, total) {
    filmSlots = [];          // the old nodes go away with the old content
    const contentEl = mkEl('div', 'tl2-content');
    const tlEnd = timelineEnd(project);
    const contentW = contentWidth(tlEnd, pxPerSec, container.clientWidth, TAIL_PX);
    contentEl.style.width = contentW + 'px';

    contentEl.appendChild(buildRuler(tlEnd, contentEl));
    contentEl.appendChild(buildLanes(project, contentEl));

    const ph = buildPlayhead(playhead);
    phEl = ph;
    contentEl.appendChild(ph);

    markers.forEach((mt, i) => {
      const mk = mkEl('div', 'tl2-marker', { title: t('İşaretçi — kaldırmak için tıkla') });
      mk.style.left = timeToX(mt, pxPerSec) + 'px';
      const flag = mkEl('span', 'tl2-marker-flag');
      mk.appendChild(flag);
      mk.addEventListener('mousedown', (e) => e.stopPropagation());
      mk.addEventListener('click', (e) => {
        e.stopPropagation();
        markers.splice(i, 1);
        render(lastProject, lastMeta);
      });
      contentEl.appendChild(mk);
    });

    // hover-scrub overlay (line + timecode + mini-thumbnail), hidden until hover
    hoverLineEl = mkEl('div', 'tl2-hoverline');
    hoverTipEl = mkEl('div', 'tl2-hovertip mono');
    hoverThumbEl = mkEl('div', 'tl2-hoverthumb');
    hoverThumbEl.innerHTML = '<div class="tl2-hoverthumb-frame"></div><div class="tl2-hoverthumb-tc mono"></div>';
    [hoverLineEl, hoverTipEl, hoverThumbEl].forEach((el) => { el.style.display = 'none'; contentEl.appendChild(el); });

    // Empty-space scrub: clicking ANY empty part of the timeline (between/below
    // lanes, gaps) moves the playhead, like the ruler. Clips, handles, gap-delete
    // buttons and the ruler handle their own mousedown, so skip those targets.
    contentEl.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (e.target.closest('.tl2-clip, .tl2-ruler, .tl2-gap, button, input')) return;
      if (e.ctrlKey || e.metaKey) { beginMarquee(e, contentEl); return; }   // Ctrl+drag → rubber-band select
      guard(handlers.onDeselect)();
      beginScrub(e, contentEl);
    });

    contentElRef = contentEl;
    return contentEl;
  }

  // ---------- full render ----------
  // Selection-only update: toggle .tl2-clip-sel on existing clip nodes + sync the
  // selection-dependent transport buttons, WITHOUT tearing down/rebuilding the DOM.
  // Falls back to a full render if the timeline hasn't been built yet.
  function renderSelection(project) {
    lastProject = project;
    const sc = container.querySelector('.tl2-scroll');
    if (!sc) { render(project, lastMeta); return; }
    const sel = project.selectedClipId;
    const selSet = new Set(project.selectedClipIds && project.selectedClipIds.length ? project.selectedClipIds : (sel ? [sel] : []));
    container.querySelectorAll('.tl2-clip').forEach((el) => {
      el.classList.toggle('tl2-clip-sel', selSet.has(el.dataset.clipId));
    });
    // transport duplicate/delete enable-state depends on whether anything is selected.
    // Target by data-ic (stable icon id) — robust vs i18n'd button titles.
    const hasSel = selSet.size > 0;
    container.querySelectorAll('[data-ic="duplicate"], [data-ic="trash"]').forEach((b) => { b.disabled = !hasSel; });
  }

  function render(project, meta) {
    lastProject = project;
    lastMeta = meta || lastMeta;
    const playhead = lastMeta.playhead;
    currentPlayhead = playhead;
    const total = lastMeta.total || timelineEnd(project);

    // Preserve scroll position across re-renders so selecting a clip (which
    // re-renders) doesn't snap the timeline back to the start.
    const _ps = (() => { const s = container.querySelector('.tl2-scroll'); return s ? { l: s.scrollLeft, t: s.scrollTop } : null; })();

    container.innerHTML = '';
    lanesWrapEl = null;

    // Resize handle (first child — drag top edge to resize #timeline height)
    container.appendChild(buildResizeHandle(container));

    // Transport row
    container.appendChild(buildTransport({ ...lastMeta, total }));

    // Scroll wrapper — built once per full render; on zoom we rebuild only its
    // content (buildContent) so the toolbar/slider survive a drag.
    const scrollEl = mkEl('div', 'tl2-scroll' + (tool === 'blade' ? ' tl-blade' : ''));
    scrollElRef = scrollEl;
    const contentEl = buildContent(project, playhead, total);
    scrollEl.appendChild(contentEl);

    // ── Left gutter with track labels (V2 / V1 / A1) ─────────────
    const main = mkEl('div', 'tl2-main');
    const gutter = mkEl('div', 'tl2-gutter');
    const gutterRuler = mkEl('div', 'tl2-gutter-ruler');
    const labelsVp = mkEl('div', 'tl2-gutter-labels');
    const labelsInner = mkEl('div', 'tl2-gutter-labels-inner');
    const labels = computeTrackLabels(project.tracks);
    [...project.tracks].reverse().forEach((tr, vi) => {
      const realIdx = project.tracks.length - 1 - vi;
      const tk = project.tracks[realIdx];
      const lab = mkEl('div', 'tl2-track-label' + (tk.hidden ? ' is-hidden' : '') + (tk.locked ? ' is-locked' : ''));
      lab.innerHTML =
        `<span class="tl2-tname">${labels[realIdx] || ''}</span>
         <span class="tl2-ticons">
           <button class="tl2-tbtn${tk.hidden ? ' off' : ''}" data-flag="hidden" title="${tk.hidden ? t('Katmanı göster') : t('Katmanı gizle')}">${icon(tk.hidden ? 'eyeOff' : 'eye', 14)}</button>
           <button class="tl2-tbtn${tk.muted ? ' off' : ''}" data-flag="muted" title="${tk.muted ? t('Sesi aç') : t('Sesi kapat')}">${icon(tk.muted ? 'mute' : 'volume', 14)}</button>
           <button class="tl2-tbtn${tk.locked ? ' on' : ''}" data-flag="locked" title="${tk.locked ? t('Kilidi aç') : t('Kilitle')}">${icon(tk.locked ? 'lock' : 'lockOpen', 14)}</button>
         </span>`;
      lab.querySelectorAll('.tl2-tbtn').forEach((b) => {
        b.onclick = (e) => { e.stopPropagation(); guard(handlers.onTrackFlag)(realIdx, b.dataset.flag); };
      });
      labelsInner.appendChild(lab);
    });
    gutterLabelsInner = labelsInner;
    labelsVp.appendChild(labelsInner);
    gutter.appendChild(gutterRuler);
    gutter.appendChild(labelsVp);
    main.appendChild(gutter);
    main.appendChild(scrollEl);
    container.appendChild(main);
    if (_ps) { scrollEl.scrollLeft = _ps.l; scrollEl.scrollTop = _ps.t; }
    refreshFilmstrips();   // wrapper is measurable only once it is in the DOM

    // keep gutter labels aligned with lanes during vertical scroll
    scrollEl.addEventListener('scroll', () => {
      labelsInner.style.transform = `translateY(${-scrollEl.scrollTop}px)`;
      scheduleFilmRefresh();
    });

    // Middle-mouse drag → pan the timeline (hand tool), like pro editors. Capture
    // phase so it pre-empts the ruler/lane scrub handlers; preventDefault kills the
    // OS middle-click autoscroll. Pans both axes (drag right → reveals later time).
    scrollEl.addEventListener('mousedown', (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX, startY = e.clientY;
      const startL = scrollEl.scrollLeft, startT = scrollEl.scrollTop;
      document.body.classList.add('tl-panning');
      const move = (ev) => {
        scrollEl.scrollLeft = startL - (ev.clientX - startX);
        scrollEl.scrollTop = startT - (ev.clientY - startY);
      };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        document.body.classList.remove('tl-panning');
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    }, true);

    // ── External media drop (bin → timeline) ─────────────────────
    // Use contentElRef (live) — a zoom drag rebuilds the content node mid-gesture.

    scrollEl.addEventListener('dragover', (e) => {
      // Always preventDefault so this element is a valid drop target.
      // (getData is not available during dragover; types IS available.)
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';

      // Only show indicators for bin media drags.
      const types = e.dataTransfer.types;
      const isMediaDrag = types.includes('application/x-samet-media') || types.includes('text/plain');
      if (!isMediaDrag || !lastProject || !lanesWrapEl) return;

      // First clip (empty timeline): no "+" dropline — just glow the invite box; the
      // clip will land at the far left (0) wherever it's dropped.
      const emptyBox = lanesWrapEl.querySelector('.tl2-empty-box');
      if (emptyBox) { emptyBox.classList.add('drag-over'); return; }

      const contentRect = contentElRef.getBoundingClientRect();
      const lanesRect = lanesWrapEl.getBoundingClientRect();
      const numTracks = lastProject.tracks.length;

      const rawSec = xToTime(e.clientX - contentRect.left, pxPerSec);
      if (!_dragSnap) {
        _dragSnap = [0, currentPlayhead,
          ...lastProject.tracks.flatMap((t) => t.clips.flatMap((c) => [c.startSec, clipEnd(c)]))
        ];
      }
      const threshold = 10 / pxPerSec;
      const startSec = snapEnabled ? snapValue(rawSec, _dragSnap, threshold) : Math.max(0, rawSec);

      const trackTarget = resolveDropTarget(e.clientY, lanesWrapEl);
      const lanes = [...lanesWrapEl.querySelectorAll('.tl2-lane')];
      if (trackTarget === 'new-top') {
        const top = (lanes[0] ? lanes[0].getBoundingClientRect().top : lanesRect.top) - contentRect.top;
        showDropLine(contentElRef, top, startSec);
      } else if (trackTarget === 'new-bottom') {
        const bottom = (lanes[lanes.length - 1] ? lanes[lanes.length - 1].getBoundingClientRect().bottom : lanesRect.bottom) - contentRect.top;
        showDropLine(contentElRef, bottom, startSec);
      } else {
        const visualLane = numTracks - 1 - trackTarget;
        const laneEl = lanes[visualLane];
        const r = laneEl ? laneEl.getBoundingClientRect() : lanesRect;
        showDropMark(contentElRef, startSec, r.top - contentRect.top, r.height);
      }
    });

    scrollEl.addEventListener('dragleave', (e) => {
      // Only clear if leaving the scroll container entirely
      if (!scrollEl.contains(e.relatedTarget)) { clearDropIndicators(); _dragSnap = null; }
    });

    scrollEl.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      clearDropIndicators();
      _dragSnap = null;

      // Only handle bin media drags (not OS file drops)
      const mediaId = e.dataTransfer.getData('application/x-samet-media')
        || e.dataTransfer.getData('text/plain');
      if (!mediaId || !mediaId.startsWith('media-')) return;

      if (!lastProject || !lanesWrapEl) return;

      // First clip on an empty timeline → always start at the far left (0), track 0,
      // regardless of where it was dropped.
      if (lastProject.tracks.every((tr) => tr.clips.length === 0)) {
        guard(handlers.onDropMedia)(mediaId, 0, 0);
        return;
      }

      const contentRect = contentElRef.getBoundingClientRect();
      const lanesRect = lanesWrapEl.getBoundingClientRect();
      const numTracks = lastProject.tracks.length;

      const rawSec = xToTime(e.clientX - contentRect.left, pxPerSec);
      const snapTargets = [0, currentPlayhead,
        ...lastProject.tracks.flatMap((t) => t.clips.flatMap((c) => [c.startSec, clipEnd(c)]))
      ];
      const threshold = 10 / pxPerSec;
      const startSec = snapEnabled ? snapValue(rawSec, snapTargets, threshold) : Math.max(0, rawSec);

      const trackTarget = resolveDropTarget(e.clientY, lanesWrapEl);

      guard(handlers.onDropMedia)(mediaId, trackTarget, startSec);
    });

    // Ctrl+wheel zoom — cursor-anchored (the time under the pointer stays put). Pure
    // VIEW zoom: changes how wide clips look (pxPerSec), never their real duration.
    // Uses applyZoom (light content rebuild) so it's smooth and keeps the toolbar.
    scrollEl.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const rect = scrollEl.getBoundingClientRect();
      const localX = e.clientX - rect.left;                 // px within the viewport
      const tUnder = (scrollEl.scrollLeft + localX) / pxPerSec;  // time under cursor
      applyZoom(pxPerSec * (e.deltaY < 0 ? 1.15 : 0.87));   // sets pxPerSec (clamped)
      scrollEl.scrollLeft = Math.max(0, tUnder * pxPerSec - localX);  // re-anchor
    }, { passive: false });
  }

  return { render, renderSelection, setPlayhead, getZoom, setZoom, setTool, toggleSnap, addMarker, fitZoom, zoomToSelection };
}
