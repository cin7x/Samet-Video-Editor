import { createProject, findClip, appendClip, addClipToTrack, removeClip, removeClips, moveClip, moveClips, resizeClip, splitClip, updateClip, updateClips, selectClip, setSelection, orderedClipIds, addTrack, addTrackAt, removeEmptyTracks, activeClips, timelineEnd, duplicateClip, setOutputRatio, closeGapBefore, removeClipsBySource, detachAudio, restoreAudio, setTrackFlag } from './model/project.js';
import { RATIOS, outputDims, nearestRatio } from './model/output.js';
import { createClip, createTextClip, clipEnd, effectiveDuration } from './model/clip.js';
import { createHistory, push, undo, redo, canUndo, canRedo } from './model/history.js';
import { createTimeline } from './ui/timeline.js';
import { createPanel } from './ui/panel.js';
import { createPreview } from './ui/preview.js';
import { createExportDialog } from './ui/export-dialog.js';
import { matchShortcut, isEditableTarget } from './ui/shortcuts.js';
import { resolveRemap } from './ui/shortcut-map.js';
import { createShortcutsEditor } from './ui/shortcuts-editor.js';
import { t, getLang, setLang } from './ui/i18n.js';
import { serialize, deserialize } from './model/project-io.js';
import { distinctSources, missingMediaMessage } from './model/media-check.js';
import { planPackage, repointProject } from './model/package-plan.js';
import { createDropzone } from './ui/dropzone.js';
import { createMediaBin } from './ui/mediabin.js';
import { createContextMenu } from './ui/context-menu.js';
import { confirmModal } from './ui/modal.js';
import { DEFAULT_ACCENT } from './model/themes.js';
import { icon } from './ui/icons.js';

// ── perf diagnostics (temporary) ─────────────────────────────────────────────
// Enable in DevTools console:  localStorage.setItem('samet-perf','1')  then reload.
// Logs how long each hot path takes + warns on any main-thread "long task" (>50ms),
// which is exactly what makes the editor feel laggy. Disable: removeItem('samet-perf').
const PERF = (() => { try { return localStorage.getItem('samet-perf') === '1'; } catch (_) { return false; } })();
function perf(label, fn) {
  if (!PERF) return fn();
  const t0 = performance.now();
  const r = fn();
  const log = () => console.log(`[perf] ${label}: ${(performance.now() - t0).toFixed(1)}ms`);
  if (r && typeof r.then === 'function') return r.finally(log);
  log();
  return r;
}
if (PERF && window.PerformanceObserver) {
  try {
    new PerformanceObserver((l) => l.getEntries().forEach((e) => {
      if (e.duration > 50) console.warn(`[perf] LONG TASK ${e.duration.toFixed(0)}ms @ ${(e.startTime / 1000).toFixed(1)}s`);
    })).observe({ entryTypes: ['longtask'] });
  } catch (_) {}
}

let history = createHistory(createProject());
let playhead = 0;
let clipboard = null;
let mediaBin = [];
let mediaCounter = 0;
// bin is assigned below after helpers are defined
let bin;
const ctxMenu = createContextMenu();
const shortcutsEditor = createShortcutsEditor();

// ── editor theme (Settings → Editör teması) ──────────────────────────────
function applyTheme(accent) {
  document.documentElement.style.setProperty('--accent', accent);
  try { localStorage.setItem('samet-theme', accent); } catch (_) {}
}
function loadTheme() {
  try { return localStorage.getItem('samet-theme') || null; } catch (_) { return null; }
}

// ── language (Settings → Dil) ─────────────────────────────────────────────
function updateStaticChrome() {
  // topbar buttons live in index.html (not re-rendered) → update their labels
  const imp = document.querySelector('#btn-import .btn-label'); if (imp) imp.textContent = t('İçe aktar');
  const exp = document.querySelector('#btn-export .btn-label'); if (exp) exp.textContent = t('Dışa aktar');
  const opn = document.querySelector('#btn-open .btn-label'); if (opn) opn.textContent = t('Aç');
  const sav = document.querySelector('#btn-save .btn-label'); if (sav) sav.textContent = t('Kaydet');
  const pkg = document.querySelector('#btn-package .btn-label'); if (pkg) pkg.textContent = t('Paketle');
}
function applyLang(l) {
  if (getLang() === l) return;
  setLang(l);
  updateStaticChrome();
  const oldRatio = document.querySelector('.ratio-wrap');   // rebuild ratio selector with new label
  if (oldRatio) oldRatio.remove();
  ratioWrapEl = null;
  // dropzone is built once → rebuild it so its empty-state text picks up the language
  dropzone.remove();
  dropzone = createDropzone(() => document.getElementById('btn-import').click());
  previewArea.appendChild(dropzone);
  preview.relabel();                                        // preview top bar (fit/fill/crop + tooltips)
  bin.render(mediaBin);                                     // media bin tabs/labels
  refresh();                                                // timeline + panel + preview + dropzone + ratio
}

// ── Ratio selector: collapsed "Oran 16:9" trigger that expands options ────────
let ratioWrapEl = null;
// Auto-pick the output ratio from the first import ONLY until the user (or a loaded project)
// settles a ratio. `wasEmpty` recurs every time the timeline is emptied, so without this latch
// re-importing after a manual ratio change would silently override the user's choice.
let ratioUserLocked = false;
function ensureRatioSelector() {
  if (ratioWrapEl) return;
  ratioWrapEl = document.createElement('div');
  ratioWrapEl.className = 'ratio-wrap';

  const options = document.createElement('div');
  options.className = 'ratio-options';
  RATIOS.forEach((ratio, i) => {
    const btn = document.createElement('button');
    btn.textContent = ratio;
    btn.dataset.ratio = ratio;
    btn.style.transitionDelay = `${i * 26}ms`;
    btn.addEventListener('click', () => {
      ratioUserLocked = true;   // explicit choice — never auto-override it later
      commit(setOutputRatio(project(), ratio));
      ratioWrapEl.classList.remove('open');
    });
    options.appendChild(btn);
  });

  const trigger = document.createElement('button');
  trigger.className = 'ratio-trigger';
  trigger.innerHTML = `<span class="rt-label">${t('Oran')}</span><b class="mono ratio-current">16:9</b>`;
  trigger.addEventListener('click', (e) => {
    e.stopPropagation();
    ratioWrapEl.classList.toggle('open');
  });

  ratioWrapEl.appendChild(options);
  ratioWrapEl.appendChild(trigger);

  document.addEventListener('mousedown', (e) => {
    if (ratioWrapEl && !ratioWrapEl.contains(e.target)) ratioWrapEl.classList.remove('open');
  });

  const topbar = document.getElementById('topbar');
  const exportBtn = document.getElementById('btn-export');
  topbar.insertBefore(ratioWrapEl, exportBtn);
}
function updateRatioSelector() {
  if (!ratioWrapEl) return;
  const active = project().outputRatio || '16:9';
  const cur = ratioWrapEl.querySelector('.ratio-current');
  if (cur) cur.textContent = active;
  for (const btn of ratioWrapEl.querySelectorAll('.ratio-options button')) {
    btn.classList.toggle('on', btn.dataset.ratio === active);
  }
}

const project = () => history.present;

// Unsaved-changes tracking → Save-button dot + close guard + autosave recovery.
let dirty = false;
function markDirty() { dirty = true; updateSaveDot(); }
function markClean() { dirty = false; updateSaveDot(); }
function updateSaveDot() {
  const d = document.getElementById('save-dot'); if (d) d.style.display = dirty ? 'block' : 'none';
  if (window.samet.setDirty) window.samet.setDirty(dirty);   // main uses this for the close guard
}

function commit(next) { history = push(history, next); markDirty(); refresh(); }
function replacePresent(next) { history = { ...history, present: next }; markDirty(); refresh(); }
// Drag-only fast path: during a live clip move/resize the playhead is stationary (preview
// frame identical) and the selection is unchanged (panel identical), so re-render ONLY the
// timeline. The full refresh runs once on mouseup (onDragEnd / onGroupMove already commit).
function refreshTimeline() {
  timeline.render(project(), { playhead, isPlaying: preview.playing, total: timelineEnd(project()) });
}
function replacePresentDrag(next) { history = { ...history, present: next }; markDirty(); refreshTimeline(); }
// Selection-only change: update the panel + toggle clip selection classes; the timeline
// DOM (clips/filmstrips/ruler) is unchanged so it is NOT rebuilt. preview.setProject is
// cheap (pool prune + renderLayers) and refreshes the selection frame. ratio/dropzone unaffected.
function replacePresentSelection(next) {
  history = { ...history, present: next };
  markDirty();
  timeline.renderSelection(project());
  panel.render(selected(), selectionMeta());
  preview.setProject(project());
}
function selected() { return findClip(project(), project().selectedClipId)?.clip; }

// ── Multi-select helpers ────────────────────────────────────────────────────
// All selected clip ids (falls back to the single primary).
function selIds() {
  const p = project();
  return (p.selectedClipIds && p.selectedClipIds.length) ? p.selectedClipIds : (p.selectedClipId ? [p.selectedClipId] : []);
}
function selClips() { return selIds().map((id) => findClip(project(), id)?.clip).filter(Boolean); }
// Apply a property patch to ALL selected clips in one undo step. visualOnly → skip audio.
function applyToSelection(patch, visualOnly) {
  let ids = selIds();
  if (visualOnly) ids = ids.filter((id) => { const c = findClip(project(), id)?.clip; return c && c.type !== 'audio'; });
  if (ids.length) commit(updateClips(project(), ids, patch));
}
// Selection kind for the panel: which tabs/controls are valid.
function selectionMeta() {
  const cs = selClips();
  const anyAudio = cs.some((c) => c.type === 'audio');
  const anyVideo = cs.some((c) => c.type === 'video');
  const anyImage = cs.some((c) => c.type === 'image');
  return { count: cs.length, anyAudio, anyVideo, anyImage, mixed: anyAudio && (anyVideo || anyImage) };
}

// ── audio waveform peaks (timeline render) ───────────────────────────────
const waveformCache = new Map();   // sourcePath -> normalized peaks[]
// Filmstrip frames are immutable per source → cache them like waveforms so re-import /
// open / recover of the same source reuses frames instead of re-decoding. Mirrors the
// main-side disk cache; this one removes intra-session duplicate IPC round-trips.
const filmstripCache = new Map();   // sourcePath -> frames[]
async function ensureFilmstrip(clipId, sourcePath, durationSec) {
  try {
    let frames = filmstripCache.get(sourcePath);
    if (!frames) {
      frames = await perf('filmstrip', () => window.samet.makeFilmstrip(sourcePath, durationSec, 10));
      if (Array.isArray(frames) && frames.length) filmstripCache.set(sourcePath, frames);
    }
    if (frames && frames.length && findClip(project(), clipId)) {
      replacePresent(updateClip(project(), clipId, { filmstrip: frames }));
    }
  } catch (_) { /* filmstrip is cosmetic — ignore failures */ }
}
async function ensureWaveform(clipId, sourcePath) {
  try {
    let peaks = waveformCache.get(sourcePath);
    if (!peaks) {
      const res = await perf('analyzeAudio', () => window.samet.analyzeAudio(sourcePath));
      if (!res || !res.peaks) return;
      peaks = res.peaks;
      waveformCache.set(sourcePath, peaks);
    }
    if (findClip(project(), clipId)) replacePresent(updateClip(project(), clipId, { waveform: peaks }));
  } catch (_) { /* waveform is cosmetic — ignore failures */ }
}
// Detach a video's audio, then compute the new audio clip's waveform.
function doDetach(id) {
  const f = findClip(project(), id);
  if (!f || f.clip.type !== 'video' || f.clip.hasAudio === false) return;
  const src = f.clip.sourcePath;
  commit(detachAudio(project(), id));
  const audioId = project().selectedClipId;        // detachAudio selects the new audio clip
  if (audioId) ensureWaveform(audioId, src);
}

function toggleMute(id) {
  const f = findClip(project(), id); if (!f) return;
  const c = f.clip;
  if (c.muted) commit(updateClip(project(), id, { muted: false, volume: c.preMuteVolume || 1 }));
  else commit(updateClip(project(), id, { muted: true, preMuteVolume: c.volume, volume: 0 }));
}

let dragBaseline = null;

const onDragStart = () => { dragBaseline = project(); };
const onMovePreview = (id, target, startSec) => {
  if (!dragBaseline) return;
  // Do NOT create a new track live during the drag — wait for drop.
  // For new-top/new-bottom targets we only show the ghost band (timeline.js handles that).
  if (target === 'new-top' || target === 'new-bottom') return;
  // Existing-track live move
  replacePresentDrag(moveClip(dragBaseline, id, target, startSec));
};
const onResizePreview = (id, edge, valueSec) => {
  if (!dragBaseline) return;
  replacePresentDrag(resizeClip(dragBaseline, id, edge, valueSec));
};
const onDragEnd = (id, target, startSec) => {
  if (!dragBaseline) return;
  let finalP;
  if (target === 'new-top') {
    const base = addTrack(dragBaseline);
    finalP = removeEmptyTracks(moveClip(base, id, base.tracks.length - 1, startSec ?? 0));
  } else if (target === 'new-bottom') {
    const base = addTrackAt(dragBaseline, 0);
    finalP = removeEmptyTracks(moveClip(base, id, 0, startSec ?? 0));
  } else {
    // Existing-track move already applied live, or resize commit — just prune empty tracks.
    finalP = removeEmptyTracks(project());
  }
  history = { past: [...history.past, dragBaseline], present: finalP, future: [] };
  dragBaseline = null;
  refresh();
};
// Split at the playhead: a selected clip → split ONLY it; nothing selected →
// split every clip the playhead is currently inside (across tracks).
function splitAtPlayhead() {
  const ph = playhead;
  const sel = selected();
  if (sel) { const n = splitClip(project(), sel.id, ph); if (n !== project()) commit(n); return; }
  const active = activeClips(project(), ph);
  if (!active.length) return;
  let next = project();
  for (const { clip } of active) next = splitClip(next, clip.id, ph);
  if (next !== project()) commit(next);
}
const onSplit = () => splitAtPlayhead();

const onTransformPreview = (id, transform) => {
  if (!dragBaseline) return;
  replacePresent(updateClip(dragBaseline, id, { transform }));
};
// Text drag/resize in the preview: live patch (cx/cy for move, fontFrac for corner
// resize) against the drag baseline (no history), then commit on release.
const onTextPreview = (id, patch) => { if (dragBaseline) replacePresent(updateClip(dragBaseline, id, patch)); };
const onTextCommit = () => {
  if (!dragBaseline) return;
  history = { past: [...history.past, dragBaseline], present: project(), future: [] };
  dragBaseline = null; markDirty(); refresh();
};

const preview = createPreview(document.getElementById('preview-area'), {
  onDragStart,
  onTransformPreview,
  onTextPreview,
  onTextCommit,
  onDragEnd,
  // Fit/Fill is a framing mode for how the (possibly cropped) clip sits in the output.
  // Keep the crop — only reset the manual pan/zoom transform. (Clearing crop here made
  // toggling Sığdır/Doldur silently un-crop the clip.)
  onFitMode: (id, mode) => { const f = findClip(project(), id); if (f) commit(updateClip(project(), id, { fitMode: mode, transform: null })); },
  onCrop: (id, crop) => { const f = findClip(project(), id); if (f) commit(updateClip(project(), id, { crop })); },
  onDeselect: () => { if (project().selectedClipId) replacePresentSelection(selectClip(project(), null)); },
  onSelectClip: (id) => { if (id !== project().selectedClipId && findClip(project(), id)) replacePresentSelection(selectClip(project(), id)); },
});

const previewArea = document.getElementById('preview-area');
let dropzone = createDropzone(() => document.getElementById('btn-import').click());
previewArea.appendChild(dropzone);
const timeline = createTimeline(document.getElementById('timeline'), {
  // Denser filmstrip frames for one clip's trimmed window, requested by the timeline
  // only when it is on screen and zoomed in far enough for the coarse strip to repeat.
  onNeedFrames(clip, n) {
    if (!clip || !clip.sourcePath) return Promise.resolve(null);
    return window.samet.makeWindowStrip(clip.sourcePath, clip.inSec || 0, clip.outSec || 0, n);
  },
  onSelect(id, mods = {}) {
    const p = project();
    if (mods.ctrl) {                                   // toggle add/remove
      const cur = (p.selectedClipIds && p.selectedClipIds.length) ? p.selectedClipIds : (p.selectedClipId ? [p.selectedClipId] : []);
      const set = new Set(cur);
      if (set.has(id)) set.delete(id); else set.add(id);
      replacePresentSelection(setSelection(p, [...set], set.has(id) ? id : null));
    } else if (mods.shift && p.selectedClipId) {        // contiguous range anchor→id
      const order = orderedClipIds(p);
      const ai = order.indexOf(p.selectedClipId), bi = order.indexOf(id);
      if (ai < 0 || bi < 0) { replacePresentSelection(selectClip(p, id)); return; }
      const [lo, hi] = ai <= bi ? [ai, bi] : [bi, ai];
      replacePresentSelection(setSelection(p, order.slice(lo, hi + 1), id));
    } else {
      replacePresentSelection(selectClip(p, id));
    }
  },
  onSelectRange(ids) { replacePresentSelection(setSelection(project(), ids)); },   // marquee
  onDeselect() { if (project().selectedClipId || (project().selectedClipIds || []).length) replacePresentSelection(selectClip(project(), null)); },
  onMute(id) { toggleMute(id); },
  onAddText() { addTextClip(); },
  onDelete(id) { if (id) commit(removeClip(project(), id)); },
  onDuplicate(id) { if (id) commit(duplicateClip(project(), id)); },
  onBladeCut(id, t) { commit(splitClip(project(), id, t)); },
  onSeek(t) { playhead = t; preview.seek(t); timeline.setPlayhead(t); },
  onScrub(t) { playhead = t; preview.seek(t); },
  onPlayPause() { preview.playing ? preview.pause() : preview.play(); refresh(); },
  onSeekStart() { playhead = 0; preview.seek(0); timeline.setPlayhead(0); },
  onSeekEnd() { const t = timelineEnd(project()); playhead = t; preview.seek(t); timeline.setPlayhead(t); },
  onFrameBack() { stepFrame(-1); },
  onFrameFwd() { stepFrame(1); },
  onLoop(on) { preview.setLoop(on); },
  onUndo() { history = undo(history); playhead = Math.min(playhead, timelineEnd(project())); refresh(); },
  onRedo() { history = redo(history); refresh(); },
  onAddTrack() { commit(addTrack(project())); },
  onTrackFlag(trackIndex, flag) { commit(setTrackFlag(project(), trackIndex, flag)); },
  onDragStart,
  onMovePreview,
  onResizePreview,
  onDragEnd,
  onGroupMove(ids, delta, trackDelta) { if (ids && ids.length && (Math.abs(delta) > 1e-6 || (trackDelta | 0) !== 0)) commit(moveClips(project(), ids, delta, trackDelta)); },
  onSplit,
  onDropMedia(mediaId, target, startSec) { addBinItemToTimeline(mediaId, target, startSec); },
  onCloseGap(id) { commit(closeGapBefore(project(), id)); },
  onContextMenu(clipId, x, y) {
    const f = findClip(project(), clipId);
    if (!f) return;
    const c = f.clip;
    const isVideo = c.type === 'video';
    const hasSound = c.type !== 'image' && c.hasAudio !== false;
    const items = [
      { label: t('Böl'), icon: icon('split', 15), hint: 'C', onClick: () => commit(splitClip(project(), clipId, playhead)) },
      { label: t('Çoğalt'), icon: icon('duplicate', 15), hint: 'Ctrl+D', onClick: () => commit(duplicateClip(project(), clipId)) },
    ];
    if (isVideo && c.hasAudio !== false && !c.detachedAudioId) items.push({ label: t('Ses ayır'), icon: icon('detach', 15), hint: 'Shift+S', onClick: () => doDetach(clipId) });
    if (isVideo && c.detachedAudioId) items.push({ label: t('Sesi kurtar'), icon: icon('detach', 15), onClick: () => commit(restoreAudio(project(), clipId)) });
    if (hasSound && !c.detachedAudioId) items.push({ label: c.muted ? t('Sesi aç') : t('Sustur'), icon: icon(c.muted ? 'mute' : 'volume', 15), onClick: () => toggleMute(clipId) });
    items.push({ separator: true });
    items.push({ label: t('Sil'), icon: icon('trash', 15), hint: 'Del', danger: true, onClick: () => commit(removeClip(project(), clipId)) });
    ctxMenu.open(x, y, items);
  },
  onSetTransition(id, tr) {
    const f = findClip(project(), id);
    if (f) commit(updateClip(project(), id, { transitionIn: tr }));
  }
});

const panel = createPanel(document.getElementById('panel'), {
  onVolumeLive(v) { selIds().forEach((id) => preview.setLiveVolume(id, v)); },
  onVolumeCommit(v) {
    const patch = { volume: v, muted: v === 0 };
    if (v > 0) patch.preMuteVolume = v;
    applyToSelection(patch);                                     // volume → all selected (audio + video)
  },
  onFadeCommit(patch) { applyToSelection(patch); },             // fade → all selected
  onTransition(tr) { const c = selected(); if (c) commit(updateClip(project(), c.id, { transitionIn: tr })); },
  onTextLive(patch) { const c = selected(); if (c && c.type === 'text') preview.setLiveText(c.id, patch); },
  onTextEdit(patch) { const c = selected(); if (c && c.type === 'text') commit(updateClip(project(), c.id, patch)); },
  onSpeedLive(s) { selIds().forEach((id) => preview.setLiveRate(id, s)); },
  onSpeedCommit(s) {
    const c = selected();
    if (!c) return;
    const oldSpeed = c.speed || 1;
    const within = playhead >= c.startSec && playhead < clipEnd(c);     // clipEnd uses old speed
    const sourceTime = within ? c.inSec + (playhead - c.startSec) * oldSpeed : null;
    applyToSelection({ speed: s });                              // speed → all selected
    if (within) {
      playhead = c.startSec + (sourceTime - c.inSec) / s;               // keep the primary's frame under the playhead
      preview.seek(playhead);
      timeline.setPlayhead(playhead);
    }
  },
  onMute() { const c = selected(); if (c) toggleMute(c.id); },
  onColorLive(patch) {
    // live filter on every selected VISUAL clip (skip audio — no color/opacity)
    selClips().forEach((c) => {
      if (c.type === 'audio') return;
      preview.setLiveColor(c.id, { ...c, ...patch });
      if (patch.opacity != null) preview.setLiveOpacity(c.id, patch.opacity);
    });
  },
  onColorCommit(patch) { applyToSelection(patch, true); },      // color/opacity → visual selected only
  onRestoreAudio() { const c = selected(); if (c && c.detachedAudioId) commit(restoreAudio(project(), c.id)); },
  onSplit() { const c = selected(); if (c) commit(splitClip(project(), c.id, playhead)); },
  onDuplicate() { const c = selected(); if (c) commit(duplicateClip(project(), c.id)); },
  onDelete() { const c = selected(); if (c) commit(removeClip(project(), c.id)); },
  onTransformReset() { const c = selected(); if (c) commit(updateClip(project(), c.id, { transform: null })); },
  onFit(mode) {
    const c = selected();
    if (!c) return;
    if (mode === 'crop') {
      // crop needs the clip rendered in the preview; if the playhead isn't inside
      // it, seek into it first so enterCrop has a live element to work on.
      if (playhead < c.startSec || playhead >= clipEnd(c)) {
        const t = c.startSec + 0.05;
        playhead = t; preview.seek(t); timeline.setPlayhead(t);
      }
      preview.enterCrop(c.id);
      return;
    }
    // Sığdır/Doldur are framing presets for how the (possibly cropped) clip sits in
    // the output. Keep the crop; only clear the manual pan/zoom transform so fit/fill
    // take effect (a leftover transform box would keep it letterboxed).
    commit(updateClip(project(), c.id, { fitMode: mode, transform: null }));
  },
  onToggleCollapse() { refresh(); },
  onDetachAudio() { const c = selected(); if (c) doDetach(c.id); },
  onTheme(accent) { applyTheme(accent); },
  onOpenShortcuts() { shortcutsEditor.open(); },
  onLang(l) { applyLang(l); },
});

bin = createMediaBin(document.getElementById('mediabin'), {
  onImport: pickAndImport,
  onItemActivate: (id) => addBinItemToTimeline(id, null, timelineEnd(project())),
  onRemoveItem: (id) => {
    const m = mediaBin.find((x) => x.id === id);
    mediaBin = mediaBin.filter((x) => x.id !== id);
    bin.render(mediaBin);
    if (!m) return;
    let next = removeClipsBySource(project(), m.sourcePath);
    if (next === project()) return;                              // no clips used it
    if (project().selectedClipId && !findClip(next, project().selectedClipId)) next = selectClip(next, null);
    commit(removeEmptyTracks(next));
  }
});

function refresh() {
  ensureRatioSelector();
  updateRatioSelector();
  perf('timeline.render', () => timeline.render(project(), { playhead, isPlaying: preview.playing, total: timelineEnd(project()) }));
  perf('panel.render', () => panel.render(selected(), selectionMeta()));
  perf('preview.setProject', () => preview.setProject(project()));
  dropzone.style.display = timelineEnd(project()) > 0 ? 'none' : 'flex';
}

document.getElementById('btn-import').onclick = pickAndImport;

function computeOutput() {
  return outputDims(project().outputRatio || '16:9');
}

function buildExportRequest(target, outPath, range) {
  const clips = [];
  project().tracks.forEach((track, trackIndex) => {
    if (track.hidden) return;            // hidden track → excluded from the export composition
    track.clips.forEach((c) => {
      let { inSec, outSec, startSec } = c;
      if (range) {
        // Clamp the clip to [range.start, range.end] and shift so output starts at 0.
        const speed = c.type === 'image' ? 1 : (c.speed || 1);
        const cEnd = c.startSec + (c.outSec - c.inSec) / speed;
        if (cEnd <= range.start + 1e-4 || c.startSec >= range.end - 1e-4) return;  // outside range
        if (c.startSec < range.start) { inSec = c.inSec + (range.start - c.startSec) * speed; startSec = range.start; }
        if (cEnd > range.end) { outSec = c.outSec - (cEnd - range.end) * speed; }
        startSec -= range.start;
      }
      clips.push({
        sourcePath: c.sourcePath, type: c.type, inSec, outSec, startSec,
        speed: c.speed, volume: c.volume, muted: c.muted || !!track.muted, transform: c.transform,
        fadeIn: c.fadeIn || 0, fadeOut: c.fadeOut || 0,
        brightness: c.brightness, contrast: c.contrast, saturation: c.saturation, temp: c.temp, opacity: c.opacity,
        width: c.width, height: c.height, fps: c.fps, codec: c.codec, fitMode: c.fitMode, crop: c.crop,
        // Source duration + audio presence: needsReencode uses them to tell an untrimmed,
        // stream-copyable clip from one whose cut the concat demuxer can't reproduce exactly.
        durationSec: c.durationSec, hasAudio: c.hasAudio,
        transitionIn: c.transitionIn ?? null,
        // text-clip fields (drawtext overlay)
        text: c.text, font: c.font, bold: c.bold, color: c.color, fontFrac: c.fontFrac, cx: c.cx, cy: c.cy,
        keyframes: c.keyframes || {},
        trackIndex,
      });
    });
  });
  clips.sort((a, b) => (a.trackIndex - b.trackIndex) || (a.startSec - b.startSec));
  return { clips, output: computeOutput(), target, outPath, quality: target.quality || 'balanced' };
}

let dialogHandle = null;
let exporting = false; // re-entrancy guard: the form stays visible during chooseOutput(),
                       // so a fast double-click could otherwise fire two concurrent exports
                       // (both encoders contend for CPU/GPU → each ~3x slower).
let exportToken = 0;   // bumped on cancel / new job — invalidates a stale continuation so a
                       // cancelled export can't paint its result onto a freshly-opened dialog.
const exporter = createExportDialog({
  onExport: async (target) => {
    if (exporting) return;
    exporting = true;
    const myToken = ++exportToken;
    try {
    const ext = target.kind === 'gif' ? 'samet.gif' : target.kind === 'audio' ? (target.audioFormat === 'wav' ? 'samet.wav' : 'samet.mp3') : 'samet.mp4';
    const out = await window.samet.chooseOutput(ext);
    if (!out) return;
    // Scope: 'selection' → export only the selected clip's span (range), shifted to 0.
    let range = null;
    if (target.scope === 'selection') {
      const c = selected();
      if (c) range = { start: c.startSec, end: clipEnd(c) };
    }
    const request = buildExportRequest(target, out, range);
    // Switch the dialog into the progress card with the known-up-front info
    // (resolution/codec are estimates here; the done receipt shows probed actuals).
    const outp = computeOutput();
    let pw = outp.width, ph = outp.height;
    if (target.height) { ph = target.height; pw = Math.round(ph * outp.width / outp.height / 2) * 2; }
    if (target.kind === 'audio') { pw = 0; ph = 0; }
    const codecLbl = target.kind === 'gif' ? 'gif'
      : target.kind === 'audio' ? (target.audioFormat || 'mp3')
      // "Orijinal" only stream-copies when every cut is keyframe-aligned, so the mode
      // isn't known until main has decided. Don't promise "kopya" here — the done
      // receipt reports the encoder that actually ran.
      : (target.height == null ? t('Orijinal') : (target.codec || 'h264'));
    if (dialogHandle) dialogHandle.begin({ file: out.split(/[\\/]/).pop(), codec: codecLbl, width: pw, height: ph });
    window.samet.onExportProgress((p) => dialogHandle && dialogHandle.setProgress(p));
    const r = await window.samet.exportProject(request);
    if (myToken !== exportToken || !dialogHandle) return; // cancelled / superseded
    if (r.cancelled) return;                              // user aborted — dialog already gone
    if (!r.ok) { dialogHandle.done({ ok: false, error: r.error }); return; }
    dialogHandle.done({
      ok: true,
      summary: {
        file: out.split(/[\\/]/).pop(),
        path: out,
        codec: r.encoder || (target.kind === 'gif' ? 'gif' : target.kind === 'audio' ? (target.audioFormat || 'mp3') : ''),
        durationSec: r.durationSec || 0,
        width: r.width || 0,
        height: r.height || 0,
        sizeBytes: r.size || 0,
        elapsedMs: r.elapsedMs || 0,
      },
    });
    } finally { if (myToken === exportToken) exporting = false; }
  },
  onCancel: () => { window.samet.cancelExport(); exportToken++; dialogHandle = null; exporting = false; },
  onReveal: (p) => window.samet.revealFile(p),
});

function sourceFps() {
  let f = 0;
  project().tracks.forEach((tr) => tr.clips.forEach((c) => { if (c.type !== 'image' && c.fps) f = Math.max(f, c.fps); }));
  return f ? Math.round(f) : 0;
}
// Tallest real media on the timeline (px). The export dialog uses this to flag resolutions
// ABOVE the source as "upscale" — re-encoding a 720p clip onto a 1080p canvas just inflates
// the file with no added detail (the 2.38MB→3.6MB "AV1 made it bigger" case).
function sourceMaxHeight() {
  let h = 0;
  project().tracks.forEach((tr) => tr.clips.forEach((c) => { if (c.type !== 'audio' && c.type !== 'text' && c.height) h = Math.max(h, c.height); }));
  return h || 0;
}
document.getElementById('btn-export').onclick = () => {
  if (timelineEnd(project()) <= 0) return;
  dialogHandle = exporter.open(computeOutput().height, sourceFps(), !!selected(), sourceMaxHeight());
};

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i;

async function addToBin(paths) {
  const wasEmpty = timelineEnd(project()) === 0;
  const newItems = [];
  for (const p of paths) {
    if (mediaBin.some((m) => m.sourcePath === p)) continue;   // already imported — don't duplicate
    try {
      let item;
      if (IMAGE_EXT.test(p)) {
        // probe real dimensions so the preview box matches the export (otherwise
        // a hardcoded 1920x1080 makes overlay images land at the wrong size/pos)
        let w = 1920, h = 1080, dur = 5;
        try {
          const pr = await window.samet.probeMedia(p);
          if (pr.width) w = pr.width;
          if (pr.height) h = pr.height;
          if (pr.durationSec && pr.durationSec > 0) dur = Math.min(pr.durationSec, 30); // animated GIF length
        } catch (_) {}
        item = {
          id: 'media-' + (++mediaCounter),
          sourcePath: p, type: 'image',
          name: p.split(/[\\/]/).pop(),
          width: w, height: h, durationSec: dur,
          fps: 0, codec: 'image',
          thumbnailPath: p
        };
      } else {
        // Probe + thumbnail are independent ffmpeg spawns (~1s each, spawn-overhead bound) —
        // run them in PARALLEL so the clip appears in ~max(1s) instead of ~sum(2s). The
        // thumbnail is computed speculatively; kept only for video (an audio file yields null).
        const [probe, thumbRaw] = await Promise.all([
          perf('probe ' + p.split(/[\\/]/).pop(), () => window.samet.probeMedia(p)),
          perf('thumbnail', () => window.samet.makeThumbnail(p)),
        ]);
        const thumbP = probe.type === 'video' ? thumbRaw : null;
        item = {
          id: 'media-' + (++mediaCounter),
          sourcePath: p, type: probe.type,
          name: p.split(/[\\/]/).pop(),
          width: probe.width || 0, height: probe.height || 0,
          durationSec: probe.durationSec || 0,
          fps: probe.fps || 0, codec: probe.codec || '',
          hasAudio: probe.type === 'audio' ? true : !!probe.hasAudio,
          sampleRate: probe.sampleRate || 0, channels: probe.channels || 0,
          thumbnailPath: thumbP
        };
      }
      mediaBin.push(item);
      newItems.push(item);
    } catch (e) {
      alert(t('Açılamadı: ') + p + '\n' + e.message);
    }
  }
  bin.render(mediaBin);

  // Auto-place first import when the timeline was empty
  if (wasEmpty && newItems.length > 0) {
    const firstItem = newItems.find((it) => it.type !== 'audio') || newItems[0];
    // Auto-pick the output ratio from the first visual import — once. The latch means it
    // never overrides a ratio the user (or a loaded project) already settled, even if the
    // timeline was later emptied and re-imported.
    if (firstItem.type !== 'audio' && !ratioUserLocked) {
      ratioUserLocked = true;
      const r = nearestRatio(firstItem.width, firstItem.height);
      if (r && r !== (project().outputRatio || '16:9')) commit(setOutputRatio(project(), r));
    }
    addBinItemToTimeline(firstItem.id, 0, 0);
  }
}

async function pickAndImport() {
  const paths = await window.samet.importFiles();
  if (paths && paths.length) addToBin(paths);
}

function addBinItemToTimeline(mediaId, target, startSec) {
  try {
    const m = mediaBin.find((x) => x.id === mediaId);
    if (!m) return;
    const clip = createClip(
      { codec: m.codec, width: m.width, height: m.height, fps: m.fps, durationSec: m.durationSec, hasAudio: m.hasAudio },
      m.sourcePath,
      { type: m.type, startSec: startSec || 0 }
    );
    // carry the bin thumbnail so the timeline clip shows imagery immediately
    // (before the async filmstrip resolves) instead of a black block
    if (m.thumbnailPath) clip.thumbnailPath = m.thumbnailPath;
    let base = project(), ti;
    if (target === 'new-top') { base = addTrack(base); ti = base.tracks.length - 1; }
    else if (target === 'new-bottom') { base = addTrackAt(base, 0); ti = 0; }
    else ti = (target == null ? 0 : target);
    commit(removeEmptyTracks(addClipToTrack(base, ti, clip)));
    if (m.type === 'video') {
      ensureFilmstrip(clip.id, m.sourcePath, m.durationSec);
    } else if (m.type === 'image') {
      replacePresent(updateClip(project(), clip.id, { filmstrip: [m.sourcePath] }));
    } else if (m.type === 'audio') {
      ensureWaveform(clip.id, m.sourcePath);
    }
  } catch (e) {
    console.error('addBinItemToTimeline error:', e);
    alert(t("Klip timeline'a eklenemedi: ") + e.message);
  }
}

document.body.addEventListener('dragover', (e) => e.preventDefault());
document.body.addEventListener('drop', (e) => {
  e.preventDefault();
  // Only handle OS file drops here (not bin→timeline drags, which timeline handles)
  if (e.dataTransfer.files.length === 0) return;
  const paths = [...e.dataTransfer.files].map((f) => window.samet.getPathForFile(f)).filter(Boolean);
  if (paths.length) addToBin(paths);
});

// "Samet ile aç" (Explorer right-click / file association) → import the file.
if (window.samet.onOpenFile) window.samet.onOpenFile((p) => { if (p) addToBin([p]); });

preview.onTime((t) => { playhead = t; timeline.setPlayhead(t); });

function stepFrame(dir) {
  const top = activeClips(project(), playhead).slice(-1)[0];
  const fps = top && top.clip.fps ? top.clip.fps : 30;
  const t = Math.max(0, Math.min(timelineEnd(project()), playhead + dir * (1 / fps)));
  playhead = t; preview.seek(t); timeline.setPlayhead(t);
}

// Add a text overlay at the playhead. Text must sit ABOVE the video, so reuse the top
// track if it has a free slot there, otherwise create a new top track for it.
function addTextClip() {
  const p = project();
  const start = playhead, dur = 3, end = start + dur;
  const top = p.tracks.length - 1;
  const topFree = top >= 0 && p.tracks[top].clips.every((c) => clipEnd(c) <= start + 0.001 || c.startSec >= end - 0.001);
  let base = topFree ? p : addTrack(p);
  const ti = base.tracks.length - 1;
  const tc = createTextClip({ startSec: start, durationSec: dur });
  base = addClipToTrack(base, ti, tc);
  base = selectClip(base, tc.id);
  commit(base);
}
async function doSave() {
  try {
    const r = await window.samet.saveProject(serialize(project()));
    if (r && r.ok) { markClean(); clearAutosave(); return true; }
  } catch (e) { alert('Kaydedilemedi: ' + e.message); }
  return false;
}

// Unsaved-changes close guard. Main intercepts the window close (when dirty) and asks
// us to show the styled confirm instead of the native OS dialog, then we report the
// choice back so main either closes or stays open.
if (window.samet.onConfirmClose) {
  window.samet.onConfirmClose(async () => {
    const choice = await confirmModal({
      title: t('Kaydedilmemiş değişiklikler'),
      tone: 'warn',
      message: t('Projede kaydedilmemiş değişiklikler var. Yine de kapatılsın mı?'),
      buttons: [
        { label: t('İptal'), value: null, kind: '' },
        { label: t('Kapat'), value: 'close', kind: 'danger' },
        { label: t('Kaydet ve kapat'), value: 'save', kind: 'primary' },
      ],
    });
    if (choice === 'save') { const ok = await doSave(); window.samet.closeChoice(ok ? 'close' : 'cancel'); return; }
    if (choice === 'close') {
      // Deliberate "close without saving" → discard the autosave so next launch does
      // NOT offer recovery. (A crash / power loss never reaches here → autosave stays
      // → recovery is offered, which is the point of the snapshot.)
      closingDiscard = true;
      clearAutosave();
      window.samet.closeChoice('close');
      return;
    }
    window.samet.closeChoice('cancel');
  });
}
/**
 * Flag clips whose source file is not on this machine and tell the user once.
 *
 * A .samet carries absolute paths, so a project shared with someone else finds nothing.
 * Left unchecked those clips draw as named but empty boxes and the first real signal is
 * the export refusing to run — which is how one user came to blame a photo for it.
 */
async function markMissingMedia(loaded) {
  const all = loaded.tracks.flatMap((tr) => tr.clips);
  let missing = [];
  try { missing = await window.samet.checkMedia(distinctSources(all)); } catch (_) { return; }
  if (!missing.length) return;
  const gone = new Set(missing);
  all.forEach((c) => { c.missing = gone.has(c.sourcePath); });
  refresh();
  confirmModal({
    title: t('Kaynak dosyalar eksik'),
    tone: 'warn',
    message: missingMediaMessage(missing)
      + '\n\n' + t('Bu klipler zaman çizgisinde işaretlendi. Dosyaları aynı konuma koyduğunuzda proje eksiksiz açılır.'),
  });
}

async function doOpen() {
  const r = await window.samet.openProject();
  if (!r || r.error) { if (r && r.error) alert(t('Açılamadı: ') + r.error); return; }
  try {
    // The folder the .samet came from: a packaged project stores its media relative to
    // it, so it opens wherever the folder was copied to.
    const baseDir = String(r.path || '').replace(/[\\/][^\\/]*$/, '');
    const loaded = deserialize(r.content, { baseDir });
    ratioUserLocked = true;   // loaded project carries its own ratio — don't auto-override on import
    history = createHistory(loaded);
    playhead = 0;
    markClean(); clearAutosave();
    refresh();
    // regenerate filmstrips for video clips
    loaded.tracks.forEach((t) => t.clips.forEach((c) => {
      if (c.type === 'audio') {
        ensureWaveform(c.id, c.sourcePath);
      } else if (c.type !== 'image') {
        ensureFilmstrip(c.id, c.sourcePath, c.durationSec);
      }
    }));
    markMissingMedia(loaded);
  } catch (e) { alert(t('Geçersiz .samet dosyası: ') + e.message); }
}

window.addEventListener('keydown', (e) => {
  if (isEditableTarget(e.target)) return;
  if (window.__sametCapturingKey) return;             // shortcut editor is capturing a key
  if (document.querySelector('.modal-back')) return;  // a dialog (e.g. export) is open
  const action = resolveRemap(e) || matchShortcut(e); // remappable 10 first, then fixed
  if (!action) return;
  e.preventDefault();
  const sel = selected();
  switch (action) {
    case 'playpause': preview.playing ? preview.pause() : preview.play(); refresh(); break;
    case 'frame-back': stepFrame(-1); break;
    case 'frame-fwd': stepFrame(1); break;
    case 'split': splitAtPlayhead(); break;
    case 'detach': if (sel) doDetach(sel.id); break;
    case 'tool-select': timeline.setTool('select'); break;
    case 'tool-blade': timeline.setTool('blade'); break;
    case 'snap': timeline.toggleSnap(); break;
    case 'marker': timeline.addMarker(); break;
    case 'delete': {
      const ids = (project().selectedClipIds && project().selectedClipIds.length) ? project().selectedClipIds : (sel ? [sel.id] : []);
      if (ids.length) commit(removeClips(project(), ids));
      break;
    }
    case 'undo': history = undo(history); playhead = Math.min(playhead, timelineEnd(project())); refresh(); break;
    case 'redo': history = redo(history); refresh(); break;
    case 'save': doSave(); break;
    case 'open': doOpen(); break;
    case 'duplicate': if (sel) commit(duplicateClip(project(), sel.id)); break;
    case 'set-in': if (sel) commit(resizeClip(project(), sel.id, 'left', playhead)); break;
    case 'set-out': if (sel) commit(resizeClip(project(), sel.id, 'right', playhead)); break;
    case 'home': playhead = 0; preview.seek(0); timeline.setPlayhead(0); break;
    case 'end': { const t = timelineEnd(project()); playhead = t; preview.seek(t); timeline.setPlayhead(t); } break;
    case 'mute': if (sel) toggleMute(sel.id); break;
    case 'deselect': replacePresentSelection(selectClip(project(), null)); break;
    case 'zoom-in': timeline.setZoom(timeline.getZoom() * 1.25); break;
    case 'zoom-selection': timeline.zoomToSelection(); break;
    case 'zoom-fit': timeline.fitZoom(); break;
    case 'zoom-out': timeline.setZoom(timeline.getZoom() * 0.8); break;
    case 'copy':
      if (sel) clipboard = { ...sel, transform: sel.transform ? { ...sel.transform } : null, filmstrip: Array.isArray(sel.filmstrip) ? [...sel.filmstrip] : [] };
      break;
    case 'paste':
      if (clipboard) {
        const m = clipboard;
        const clip = createClip(
          { codec: m.codec, width: m.width, height: m.height, fps: m.fps, durationSec: m.durationSec },
          m.sourcePath,
          { type: m.type, startSec: playhead }
        );
        // carry over the edited properties from the copied clip
        Object.assign(clip, {
          inSec: m.inSec, outSec: m.outSec, volume: m.volume, speed: m.speed,
          muted: m.muted, preMuteVolume: m.preMuteVolume,
          transform: m.transform ? { ...m.transform } : null,
          filmstrip: Array.isArray(m.filmstrip) ? [...m.filmstrip] : []
        });
        // place on the copied clip's original track if it still exists, else track 0; addClipToTrack snaps to avoid overlap
        const f = findClip(project(), m.id);
        const ti = f ? f.trackIndex : 0;
        commit(addClipToTrack(project(), ti, clip));
      }
      break;
  }
});

// Re-render timeline on window resize so ruler/lanes fill the new width
let _resizeRaf = null;
window.addEventListener('resize', () => {
  if (_resizeRaf) cancelAnimationFrame(_resizeRaf);
  _resizeRaf = requestAnimationFrame(() => {
    timeline.render(project(), { playhead, isPlaying: preview.playing, total: timelineEnd(project()) });
  });
});

// Apply the saved editor theme before first paint of the panel swatches.
const _savedTheme = loadTheme();
if (_savedTheme) { applyTheme(_savedTheme); panel.setAccent(_savedTheme); }
else { panel.setAccent(DEFAULT_ACCENT); }   // fresh user → highlight the default (blue) swatch

refresh();
updateStaticChrome();   // topbar button labels in the saved language

// Fit the brand SVG's viewBox to its actual glyph bounds so the wordmark is
// tight + left-aligned (the authored 0..180 box has empty space on the left).
function fitBrandLogo() {
  const svg = document.querySelector('.brand-cut-svg');
  if (!svg || !svg.getBBox) return;
  try {
    const bb = svg.getBBox();
    if (!bb || !bb.width) return;
    const padX = 1.5;
    const x = bb.x - padX, w = bb.width + padX * 2, h = 48;
    svg.setAttribute('viewBox', `${x} 0 ${w} ${h}`);
    svg.setAttribute('width', Math.round((w * 26) / h));
    svg.setAttribute('height', 26);
  } catch (_) { /* getBBox unavailable until laid out — ignore */ }
}
fitBrandLogo();
if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitBrandLogo);  // refit once webfont metrics load

// ── Save / Open buttons ────────────────────────────────────────────────────

// ── Projeyi paketle ─────────────────────────────────────────────────────────
//
// A .samet stores absolute source paths, so sending one to someone else sends nothing
// they can open — the clips arrive named but empty. Packaging copies the footage the
// edit actually uses next to the project file and writes the project with relative
// paths, so the folder opens on any machine.
//
// Trimmed, not whole: a montage cut from 18-minute captures uses a few hundred megabytes
// of a source that is tens of gigabytes. The pad is what the other person can still
// stretch a cut into; past it they cannot, and that is the trade for a package that can
// actually be sent.
let packaging = false;

async function doPackage() {
  if (packaging) return;
  const clips = project().tracks.flatMap((tr) => tr.clips);
  if (!clips.length) return;

  const missing = await window.samet.checkMedia(distinctSources(clips));
  if (missing.length) {
    confirmModal({
      title: t('Paketlenemiyor'),
      tone: 'warn',
      message: t('Paketlemek için kaynak dosyaların bu bilgisayarda olması gerekir.') + '\n\n' + missingMediaMessage(missing),
    });
    return;
  }

  const padSec = await askPackagePad();
  if (padSec == null) return;

  const destDir = await window.samet.choosePackageDir();
  if (!destDir) return;

  packaging = true;
  const dlg = openPackageProgress();
  try {
    const plan = planPackage(clips, { padSec });
    window.samet.onPackageProgress((p) => dlg.setProgress(p));
    const resolved = await window.samet.copyPackageMedia(destDir, {
      segments: plan.segments,
      whole: plan.whole,
    });
    if (resolved.cancelled) { dlg.close(); return; }
    if (resolved.error) { dlg.done({ ok: false, error: resolved.error }); return; }

    const packaged = repointProject(project(), plan, resolved);
    const w = await window.samet.writePackageProject(destDir, serialize(packaged));
    if (!w.ok) { dlg.done({ ok: false, error: w.error }); return; }

    dlg.done({
      ok: true,
      path: w.path,
      dir: destDir,
      files: (resolved.segments || []).length + (resolved.whole || []).length,
      bytes: resolved.bytes || 0,
    });
  } catch (err) {
    dlg.done({ ok: false, error: String(err && err.message || err) });
  } finally {
    packaging = false;
  }
}

/** Ask how much room the other person gets around each cut. */
function askPackagePad() {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `
      <div class="modal">
        <div class="modal-head"><h3>${t('Projeyi paketle')}</h3><button id="x" class="icon-btn" title="${t('Kapat')}">✕</button></div>
        <div class="pkg-body">
          <p class="pkg-note">${t('Proje ve kullandığı görüntü tek klasöre çıkarılır. O klasörü gönderdiğiniz kişi kurguyu açar, izler ve düzenlemeye devam eder.')}</p>
          <div class="label">${t('Kesim payı (saniye)')}</div>
          <input id="pkg-pad" class="pkg-pad" type="number" min="0" max="60" step="1" value="3">
          <p class="pkg-note">${t('Her klibin iki yanına bu kadar fazladan görüntü kopyalanır — karşı taraf kesimi bu kadar oynatabilir. Büyütmek paketi büyütür.')}</p>
        </div>
        <div class="exp-acts"><button id="go" class="btn primary">${t('Paketle')}</button></div>
      </div>`;
    document.body.appendChild(back);
    const done = (v) => { back.remove(); resolve(v); };
    back.querySelector('#x').onclick = () => done(null);
    back.addEventListener('mousedown', (e) => { if (e.target === back) done(null); });
    back.querySelector('#go').onclick = () => {
      const n = Number(back.querySelector('#pkg-pad').value);
      done(isFinite(n) && n >= 0 ? n : 3);
    };
  });
}

function openPackageProgress() {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `
    <div class="modal exp-progress">
      <div class="exp-top">
        <span class="exp-spin"><svg viewBox="0 0 24 24"><circle class="exp-tr" cx="12" cy="12" r="9"/><circle class="exp-pg" cx="12" cy="12" r="9"/></svg></span>
        <div><h3>${t('Paketleniyor')}</h3><div class="exp-sub">${t('Görüntü kopyalanıyor…')}</div></div>
      </div>
      <div class="exp-barrow">
        <div class="exp-track exp-prep"><div class="exp-fill" id="pkg-fill"></div></div>
        <div class="exp-meta"><span>${t('Kopyalanıyor')}</span><span id="pkg-pct" class="mono">%0</span></div>
      </div>`;
  document.body.appendChild(back);

  const fmtSize = (b) => {
    const gb = b / 1073741824;
    return gb >= 1 ? `${gb.toFixed(2)} GB` : `${Math.max(1, Math.round(b / 1048576))} MB`;
  };

  return {
    setProgress(p) {
      const pct = Math.max(0, Math.min(100, Math.round(p)));
      const fill = back.querySelector('#pkg-fill');
      const trk = back.querySelector('.exp-track');
      if (trk && pct > 0) trk.classList.remove('exp-prep');
      if (fill) fill.style.width = pct + '%';
      const lbl = back.querySelector('#pkg-pct');
      if (lbl) lbl.textContent = '%' + pct;
    },
    close() { back.remove(); },
    done(res) {
      const m = back.querySelector('.modal');
      if (!m) return;
      m.classList.remove('exp-progress');
      if (!res.ok) {
        m.innerHTML = `
          <div class="modal-head"><h3>${t('Projeyi paketle')}</h3><button id="x" class="icon-btn">✕</button></div>
          <div class="exp-err"><p>${t('✗ Hata: ')}${String(res.error || '')}</p>
            <div class="exp-done-row"><button id="ok" class="btn small">${t('Tamam')}</button></div></div>`;
      } else {
        m.innerHTML = `
          <div class="modal-head"><h3>${t('Paket hazır')}</h3><button id="x" class="icon-btn">✕</button></div>
          <div class="exp-err">
            <p>${res.files} ${t('dosya')} · ${fmtSize(res.bytes)}<br>${String(res.dir || '')}</p>
            <p class="pkg-note">${t('Bu klasörün tamamını gönderin. Karşı taraf içindeki proje.samet dosyasını açar.')}</p>
            <div class="exp-done-row">
              <button id="reveal" class="btn small">${t('Klasörde göster')}</button>
              <button id="ok" class="btn small">${t('Tamam')}</button>
            </div>
          </div>`;
        const rev = m.querySelector('#reveal');
        if (rev) rev.onclick = () => window.samet.revealFile(res.path);
      }
      const x = m.querySelector('#x'); if (x) x.onclick = () => back.remove();
      const ok = m.querySelector('#ok'); if (ok) ok.onclick = () => back.remove();
    },
  };
}

document.getElementById('btn-package').onclick = doPackage;

document.getElementById('btn-save').onclick = doSave;
document.getElementById('btn-open').onclick = doOpen;

// ── Autosave + close/crash recovery ─────────────────────────────────────────
// The undo history + project are in-memory only; a crash or accidental close
// would wipe the whole edit. Snapshot to localStorage while dirty and offer to
// restore on next launch. (Project refs are tiny — file paths, not media.)
const AUTOSAVE_KEY = 'samet-autosave';
let closingDiscard = false;   // set when the user chose "close without saving" → stop re-writing
function clearAutosave() { try { localStorage.removeItem(AUTOSAVE_KEY); } catch (_) {} }
function writeAutosave() {
  if (closingDiscard || !dirty || timelineEnd(project()) <= 0) return;
  try { localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ t: Date.now(), data: serialize(project()) })); } catch (_) {}
}
setInterval(writeAutosave, 8000);

async function tryRecover() {
  let raw; try { raw = localStorage.getItem(AUTOSAVE_KEY); } catch (_) { return; }
  if (!raw) return;
  let snap; try { snap = JSON.parse(raw); } catch (_) { clearAutosave(); return; }
  if (!snap || !snap.data) return;
  const when = snap.t ? new Date(snap.t).toLocaleString() : '';
  const choice = await confirmModal({
    title: t('Kaydedilmemiş oturum'),
    tone: 'info',
    message: t('Önceki oturumdan kaydedilmemiş bir çalışma bulundu. Geri yüklensin mi?') + (when ? ` (${when})` : ''),
    buttons: [
      { label: t('Sil'), value: null, kind: '' },
      { label: t('Geri yükle'), value: 'restore', kind: 'primary' },
    ],
  });
  if (choice !== 'restore') {
    clearAutosave();
    return;
  }
  try {
    const loaded = deserialize(snap.data);
    ratioUserLocked = true;   // restored project carries its own ratio — don't auto-override on import
    history = createHistory(loaded);
    playhead = 0;
    markDirty();   // recovered, not yet written to a .samet file
    refresh();
    loaded.tracks.forEach((tr) => tr.clips.forEach((c) => {
      if (c.type === 'audio') ensureWaveform(c.id, c.sourcePath);
      else if (c.type !== 'image') ensureFilmstrip(c.id, c.sourcePath, c.durationSec);
    }));
    markMissingMedia(loaded);   // a recovered project can point at media that has since moved
  } catch (_) { clearAutosave(); }
}

// ── GPU encoder badge (gamer/GPU identity) ──────────────────────────────────
(async () => {
  try {
    const enc = await window.samet.detectEncoder();
    const badge = document.getElementById('gpu-badge');
    if (!badge || !enc) return;
    const map = {
      h264_nvenc: 'NVENC', hevc_nvenc: 'NVENC', av1_nvenc: 'NVENC',
      h264_qsv: 'QSV', av1_qsv: 'QSV', h264_amf: 'AMF', av1_amf: 'AMF',
      libx264: 'CPU', libsvtav1: 'CPU',
    };
    const label = map[enc] || 'CPU';
    badge.textContent = label;
    badge.classList.toggle('gpu', label !== 'CPU');   // accent-tint when a HW encoder is live
    badge.title = t('Aktif video kodlayıcı: ') + enc;
  } catch (_) {}
})();

updateSaveDot();
tryRecover();
