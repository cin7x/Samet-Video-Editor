import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { mkdirSync, existsSync, statSync, readdirSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { writeFile, readFile, rm, appendFile, rename } from 'node:fs/promises';
import { resolveFfmpegPath, resolveFfprobePath } from './ffmpeg/paths.js';
import { detectEncoder, detectAv1Encoder } from './ffmpeg/encoder-detect.js';
import { probeMedia } from './ffmpeg/probe.js';
import { buildArgs, needsReencode, _internal as cbInternal } from './ffmpeg/command-builder.js';
import { probeKeyframeMap, probeKeyframesNear } from './ffmpeg/keyframe-probe.js';
import { segmentCopyBuild } from './ffmpeg/packager.js';
import { packageRelPath, snapDownToKeyframePair } from './src/model/package-plan.js';
import { planSegments, windowRequest, windowAudioRequest, segmentConcatBuild, overallPercent } from './ffmpeg/segment-plan.js';
import { runFfmpeg, cancelExport, resetCancel } from './ffmpeg/runner.js';
import { reducePeaks } from './src/model/peaks.js';
import { ensureOutputExt } from './src/model/output.js';
import { distinctSources, missingMediaMessage } from './src/model/media-check.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// "Samet ile aç" — when launched from Explorer's right-click / file association,
// the media path arrives as a command-line arg. Pick the first existing media path.
const MEDIA_EXT = /\.(mp4|mov|mkv|webm|avi|m4v|png|jpe?g|gif|webp|bmp|mp3|wav|aac|m4a|ogg|flac)$/i;
function mediaFromArgv(argv) {
  for (const a of argv || []) {
    if (typeof a !== 'string' || a.startsWith('-')) continue;
    if (MEDIA_EXT.test(a) && existsSync(a)) return a;
  }
  return null;
}
let pendingFile = mediaFromArgv(process.argv.slice(1));

function sendOpenFile(win, p) {
  if (!win || !p) return;
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', () => win.webContents.send('open-file', p));
  } else {
    win.webContents.send('open-file', p);
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#0b0b12',
    title: 'Samet',
    icon: path.join(__dirname, 'icon.png'),
    // Hide the OS title bar (removes the separate "Samet" + icon strip); the app
    // topbar becomes the title bar. Native min/max/close are drawn as an overlay
    // top-right (keeps resize + Win11 snap layouts).
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0b0b0e', symbolColor: '#c7c7d0', height: 52 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  win.removeMenu();
  win.loadFile('index.html');
  // Open a file passed via "Samet ile aç" on first launch.
  if (pendingFile) { sendOpenFile(win, pendingFile); pendingFile = null; }

  // Perf-diag session (launch with SAMET_PERF=1): removeMenu() killed the Ctrl+Shift+I
  // accelerator, so open DevTools ourselves, and mirror every renderer "[perf]" line to
  // a log file so the trace can be read without copy-pasting the console.
  if (process.env.SAMET_PERF === '1' || existsSync(path.join(tmpdir(), 'samet-perf.flag'))) {
    win.webContents.openDevTools({ mode: 'bottom' });
    win.webContents.on('console-message', (...a) => {
      const msg = (a[1] && typeof a[1] === 'object') ? a[1].message : a[2];
      if (msg && /^\[perf\]/.test(String(msg))) appendFile(path.join(tmpdir(), 'samet-perf.log'), msg + '\n').catch(() => {});
    });
    // Auto-arm the renderer's PERF flag (set in localStorage BEFORE its module reads it),
    // so the user just uses the app — no console typing. Reload once to apply, guarded so
    // it doesn't loop.
    let perfArmed = false;
    win.webContents.on('did-finish-load', async () => {
      if (perfArmed) return; perfArmed = true;
      try {
        const on = await win.webContents.executeJavaScript("localStorage.getItem('samet-perf')");
        if (on !== '1') { await win.webContents.executeJavaScript("localStorage.setItem('samet-perf','1')"); win.webContents.reload(); }
      } catch (_) {}
    });
  }

  // Unsaved-changes close guard. The renderer pushes its dirty flag via 'set-dirty';
  // on close we ask for confirmation (autosave still allows recovery either way).
  // A simple confirm — never traps the window (the user can always choose Kapat).
  win.on('close', (e) => {
    if (!isDirty || forceQuit) return;
    // Hand off to the renderer's styled confirm modal instead of the native OS dialog.
    // Block this close; the renderer reports the choice via 'app-close-choice'.
    e.preventDefault();
    win.webContents.send('confirm-close');
  });
}

// Dirty state mirrored from the renderer for the close guard.
let isDirty = false;
let forceQuit = false;
ipcMain.on('set-dirty', (_e, v) => { isDirty = !!v; });
// Renderer's answer to the styled close confirm: 'close' → really quit, else stay.
ipcMain.on('app-close-choice', (e, choice) => {
  if (choice !== 'close') return;            // İptal → stay open
  forceQuit = true;                          // skip the guard on the next close
  const win = BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getAllWindows()[0];
  if (win) win.close();
});

// Single-instance lock: a second launch (e.g. running `npm start` again while
// an instance is alive) would otherwise spawn a rival process that fights over
// the same userData/GPU cache → the "Unable to move the cache (0x5)" warnings
// and flaky window launch. Instead, focus the existing window and exit.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      // "Samet ile aç" on a second launch → import into the running instance.
      sendOpenFile(win, mediaFromArgv(argv.slice(1)));
    }
  });
  app.whenReady().then(() => { createWindow(); sweepOldTemp(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
}

// One-shot startup sweep: remove orphaned samet-(thumb|fs)-* temp entries older than 7
// days. Filmstrip/thumb temp files are otherwise never cleaned up. Best-effort, async.
async function sweepOldTemp() {
  try {
    const { readdir, stat, rm: rmAsync } = await import('node:fs/promises');
    const dir = tmpdir();
    const entries = await readdir(dir);
    const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
    for (const name of entries) {
      if (!/^samet-(thumb|fs)-/.test(name)) continue;
      const full = path.join(dir, name);
      try { const s = await stat(full); if (s.mtimeMs < cutoff) await rmAsync(full, { recursive: true, force: true }); }
      catch (_) {}
    }
  } catch (_) {}
}

const ctx = () => ({ isPackaged: app.isPackaged, appDir: __dirname, resourcesPath: process.resourcesPath });
const FFMPEG = () => resolveFfmpegPath(ctx());
const FFPROBE = () => resolveFfprobePath(ctx());

ipcMain.handle('import-files', async () => {
  const r = await dialog.showOpenDialog({
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Medya', extensions: ['mp4','mov','mkv','webm','avi','m4v','png','jpg','jpeg','gif','webp','bmp','mp3','wav','aac','m4a','ogg','flac'] },
      { name: 'Video', extensions: ['mp4','mov','mkv','webm','avi','m4v'] },
      { name: 'Görsel / GIF', extensions: ['png','jpg','jpeg','gif','webp','bmp'] },
      { name: 'Ses', extensions: ['mp3','wav','aac','m4a','ogg','flac'] },
    ]
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('probe-media', (_e, p) => probeMedia(FFPROBE(), p));

// Raw bytes of a local file — the renderer's ImageDecoder needs the GIF buffer to
// decode it frame-by-frame (fetch(file://) is blocked under webSecurity). Returns a
// Buffer (arrives as a Uint8Array on the renderer side).
ipcMain.handle('read-file-bytes', async (_e, p) => {
  try { return await readFile(p); } catch (_) { return null; }
});

ipcMain.handle('make-thumbnail', (_e, src) => new Promise((resolve) => {
  const out = path.join(tmpdir(), 'samet-thumb-' + Date.now() + '-' + Math.floor(performance.now()) + '.jpg');
  execFile(FFMPEG(), ['-y','-ss','0','-i',src,'-frames:v','1','-vf','scale=320:-2', out],
    (err) => resolve(err ? null : out));
}));


// Per-source deterministic filmstrip dir (sourcePath + mtime + count). If the frames
// already exist on disk we return them without spawning ffmpeg — re-import / open /
// recover of the same source no longer re-decodes.
function filmstripDir(src, n) {
  let mtime = 0;
  try { mtime = Math.floor(statSync(src).mtimeMs); } catch (_) {}
  const key = createHash('sha1').update(`${src}|${mtime}|${n}`).digest('hex').slice(0, 16);
  return path.join(tmpdir(), 'samet-fs-' + key);
}

// All f<idx>.jpg frames already on disk for this source, numerically sorted.
function cachedStrip(outDir) {
  if (!existsSync(outDir)) return [];
  try {
    return readdirSync(outDir)
      .filter((f) => /^f\d+\.jpg$/.test(f))
      .sort((a, b) => parseInt(a.slice(1), 10) - parseInt(b.slice(1), 10))
      .map((f) => path.join(outDir, f));
  } catch (_) { return []; }
}

// One ffmpeg per frame (fast keyframe seek). SOFTWARE decode on purpose: a single frame
// decodes in ~15ms — the ~1s cost is process-spawn/OS (Defender scan of ffmpeg.exe + DLL
// load), which `-hwaccel cuda` only ADDS to (GPU context init) without speeding a 1-frame
// decode (measured slower). Used for long sources where a linear single pass would be worse.
function extractFrame(src, t, out) {
  return new Promise((res) => {
    execFile(FFMPEG(), ['-y', '-ss', String(t), '-i', src, '-frames:v', '1', '-vf', 'scale=-1:120', out],
      (err) => res(!err));
  });
}

// Sample ~n evenly-spaced frames in ONE ffmpeg pass → ONE process spawn instead of n.
// The dominant import cost is per-spawn OS overhead (~1s each), so collapsing 10 spawns to
// 1 is the big win (measured 3.9s → ~2s). Only worthwhile for SHORT clips: a single pass
// decodes the file LINEARLY, so a long/120fps source would decode thousands of frames just
// to sample n — those go through the per-frame seek path instead. `-start_number 0` names
// frames f0..f(n-1), matching the seek path + the cache.
function extractStripSinglePass(src, dur, n, outDir) {
  return new Promise((res) => {
    execFile(FFMPEG(), ['-y', '-i', src, '-vf', `fps=${n}/${dur},scale=-1:120`,
      '-frames:v', String(n), '-start_number', '0', path.join(outDir, 'f%d.jpg')],
      (err) => res(!err));
  });
}

const STRIP_SINGLE_PASS_MAX_SEC = 60;   // above this, a linear single-pass decode costs more than seeking

ipcMain.handle('make-filmstrip', async (_e, src, durationSec, count) => {
  const n = Math.max(1, Math.min(Math.round(count) || 10, 20));
  const outDir = filmstripDir(src, n);
  const dur = durationSec && durationSec > 0 ? durationSec : 1;

  // Cache hit: return whatever frames are on disk (≥1). Tolerant of a single pass that
  // produced slightly fewer than n (fps rounding) — don't re-decode over one missing frame.
  const cached = cachedStrip(outDir);
  if (cached.length) return cached;
  mkdirSync(outDir, { recursive: true });

  // Short clip → single-pass (1 spawn). Fall through to per-frame seeks if it produced nothing.
  if (dur <= STRIP_SINGLE_PASS_MAX_SEC) {
    if (await extractStripSinglePass(src, dur, n, outDir)) {
      const frames = cachedStrip(outDir);
      if (frames.length) return frames;
    }
  }

  // Long clip (or single-pass failed): per-frame seeks, ALL in parallel — software decode,
  // no cuda. Centered sample times, one file per frame.
  const wanted = [];
  for (let i = 0; i < n; i++) {
    wanted.push({ t: (dur * (i + 0.5)) / n, out: path.join(outDir, 'f' + i + '.jpg') });
  }
  await Promise.all(wanted.map(async (w) => {
    if (existsSync(w.out)) return;
    await extractFrame(src, w.t, w.out);
  }));
  return wanted.filter((w) => existsSync(w.out)).map((w) => w.out);
});

// Extra filmstrip frames for ONE clip's [inSec,outSec] window. Requested lazily by
// the timeline when the user has zoomed in far enough that the import-time strip
// repeats frames — NEVER during import, so import cost is unchanged. One ffmpeg
// spawn, and it only decodes the window (a couple of seconds), not the source.
function windowStripDir(src, a, b, n) {
  let mtime = 0;
  try { mtime = Math.floor(statSync(src).mtimeMs); } catch (_) {}
  const key = createHash('sha1').update(`${src}|${mtime}|w${a.toFixed(3)}-${b.toFixed(3)}|${n}`).digest('hex').slice(0, 16);
  return path.join(tmpdir(), 'samet-ws-' + key);
}

ipcMain.handle('make-window-strip', async (_e, src, inSec, outSec, count) => {
  const n = Math.max(2, Math.min(Math.round(count) || 8, 16));
  const a = Math.max(0, Number(inSec) || 0);
  const b = Math.max(a + 0.05, Number(outSec) || 0);
  const span = b - a;
  const outDir = windowStripDir(src, a, b, n);

  const cached = cachedStrip(outDir);
  if (cached.length) return cached;
  mkdirSync(outDir, { recursive: true });

  await new Promise((res) => {
    execFile(FFMPEG(), ['-y', '-ss', String(a), '-t', String(span), '-i', src,
      '-vf', `fps=${n}/${span},scale=-1:120`, '-frames:v', String(n),
      '-start_number', '0', path.join(outDir, 'f%d.jpg')], () => res());
  });
  return cachedStrip(outDir);
});

// Human label per container, for the save dialog's file-type filter.
const EXT_LABEL = { mp4: 'MP4 video', gif: 'GIF', mp3: 'MP3 ses', wav: 'WAV ses' };

ipcMain.handle('choose-output', async (_e, name) => {
  // The renderer passes a default filename ('samet.mp4' / 'samet.gif' / ...) — the
  // extension in it IS the container the export target needs.
  const ext = (path.extname(String(name || '')).slice(1) || 'mp4').toLowerCase();
  // Without `filters` Windows sets no default extension, so a user who retypes the
  // filename ('samet.mp4' -> 'sametss') hands ffmpeg an extensionless path and every
  // tier of the fallback ladder dies on "Unable to choose an output format".
  const r = await dialog.showSaveDialog({
    defaultPath: name,
    filters: [{ name: EXT_LABEL[ext] || ext.toUpperCase(), extensions: [ext] }],
  });
  if (r.canceled || !r.filePath) return null;
  // Backstop for what the dialog's default extension can't cover: other platforms, and
  // a wrong extension typed on purpose.
  return ensureOutputExt(r.filePath, ext);
});

function probeDurationSec(file) {
  return new Promise((resolve) => {
    execFile(FFPROBE(), ['-v', 'quiet', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], (err, stdout) => {
      if (err) return resolve(0);
      const d = parseFloat(String(stdout).trim());
      resolve(isFinite(d) ? d : 0);
    });
  });
}

// --- Segmented render -------------------------------------------------------
//
// One ffmpeg call per project opens one input and keeps one overlay alive per clip for
// the whole timeline. Measured: 1.8 GB peak at 10 clips, 5.9 GB at 50 (the machine that
// reported this was at 97% RAM with ffmpeg holding 5,591 MB and the CPU at 7.5% — it was
// paging, not encoding), plus ~0.015 s of filter overhead per clip per output second,
// and a hard stop near 80 clips where the command line passes Windows' 32,767-character
// limit and spawn fails with ENAMETOOLONG.
//
// Rendering window by window bounds all three: a window only carries the clips that
// overlap it, so inputs, memory and command length stop growing with project length.
// Below the threshold the single pass is left alone — it is simpler and skips the
// concat/mux tail.
const SEGMENT_MIN_CLIPS = 8;
const SEGMENT_MAX_CLIPS_PER_WINDOW = 6;
const SEGMENT_MAX_WINDOW_SEC = 60;
// Windows are the work; the concat and mux that follow are copies and take seconds.
const SEGMENT_RENDER_SHARE = 0.95;

function mediaClipCount(request) {
  return request.clips.filter((c) => c.type !== 'text').length;
}

function shouldSegment(request, build) {
  return build.mode === 'encode' && mediaClipCount(request) >= SEGMENT_MIN_CLIPS;
}

/**
 * Render `request` window by window and assemble the result at request.outPath.
 *
 * Audio is windowed too, as WAV. Two things force that shape: the audio pass opens the
 * same inputs as the video one, so running it over the whole timeline hits the same
 * command-line wall (measured: past 32,767 characters at 150 clips), and PCM is the only
 * format that survives a -c copy concat sample-exactly — AAC would leak its ~1024-sample
 * priming delay at every seam. Sound is encoded once, at the final mux.
 *
 * Returns the same shape as runFfmpeg: { ok } | { ok:false, error } | { ok:false, cancelled }.
 */
async function renderSegmented(request, encoder, totalSec, onProgress) {
  const windows = planSegments(request.clips, {
    maxClips: SEGMENT_MAX_CLIPS_PER_WINDOW,
    maxWindowSec: SEGMENT_MAX_WINDOW_SEC,
  });
  if (!windows.length) return { ok: false, error: 'Dışa aktarılacak klip yok' };

  // Whether the single-pass build would have carried audio — reuse its own decision
  // rather than re-deriving the muted/ramp rules here.
  const wantsAudio = buildArgs(request, encoder).args.includes('[aout]');

  const dir = mkdtempSync(path.join(tmpdir(), 'samet-seg-'));
  const clean = () => { try { rmSync(dir, { recursive: true, force: true }); } catch (_) {} };

  try {
    const files = [];
    const wavs = [];
    for (let i = 0; i < windows.length; i++) {
      const file = path.join(dir, `seg-${String(i).padStart(4, '0')}.mp4`);
      const sub = windowRequest(request, windows[i], file);
      const winDur = windows[i].endSec - windows[i].startSec;
      const report = (p) => onProgress(overallPercent(windows, i, p) * SEGMENT_RENDER_SHARE);

      let r = await runFfmpeg(FFMPEG(), buildArgs(sub, encoder), winDur, report);
      // A window that fails is retried once on the software path — the same last-resort
      // tier the single-pass ladder ends on, applied per window instead of per project.
      if (!r.ok && !r.cancelled) {
        r = await runFfmpeg(FFMPEG(), buildArgs({ ...sub, noHwaccel: true }, 'libx264'), winDur, report);
      }
      if (!r.ok) { clean(); return r; }
      files.push(file);

      if (wantsAudio) {
        const wav = path.join(dir, `seg-${String(i).padStart(4, '0')}.wav`);
        r = await runFfmpeg(FFMPEG(), buildArgs(windowAudioRequest(request, windows[i], wav), encoder), winDur, () => {});
        if (!r.ok) { clean(); return r; }
        wavs.push(wav);
      }
    }

    const videoOnlyOut = wantsAudio ? path.join(dir, 'video.mp4') : request.outPath;
    let r = await runFfmpeg(FFMPEG(), segmentConcatBuild(files, videoOnlyOut), totalSec, () => {});
    if (!r.ok) { clean(); return r; }

    if (wantsAudio) {
      const wav = path.join(dir, 'audio.wav');
      r = await runFfmpeg(FFMPEG(), segmentConcatBuild(wavs, wav), totalSec, () => {});
      if (!r.ok) { clean(); return r; }

      // The one place sound is encoded. No -shortest: every window was padded to its
      // exact length, so the two streams already match and a mismatch would be a bug
      // worth seeing rather than silently trimming away.
      r = await runFfmpeg(FFMPEG(), {
        mode: 'encode',
        args: ['-y', '-i', videoOnlyOut, '-i', wav,
          '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
          '-progress', 'pipe:1', '-nostats', request.outPath],
      }, totalSec, () => {});
      if (!r.ok) { clean(); return r; }
    }

    onProgress(100);
    clean();
    return { ok: true, segments: windows.length };
  } catch (err) {
    clean();
    return { ok: false, error: String(err && err.message || err) };
  }
}

// Sources the project points at that are not on this machine. Used by the renderer when
// a project is opened, and by the export preflight below.
ipcMain.handle('check-media', (_e, paths) => (paths || []).filter((p) => p && !existsSync(p)));

ipcMain.handle('export-project', async (e, request) => {
  const t0 = Date.now();
  resetCancel();  // clear any stale cancel latch from a prior job

  // Preflight. Without it a missing source is only discovered inside ffmpeg, after the
  // whole fallback ladder has run, and the user is handed ffmpeg's own wording about a
  // path instead of being told which of their files is gone. Checked here in main so
  // the renderer cannot skip it.
  const missing = distinctSources(request.clips).filter((p) => !existsSync(p));
  if (missing.length) {
    return { ok: false, error: 'Dışa aktarılamadı — kaynak dosyalar eksik.\n\n' + missingMediaMessage(missing) };
  }
  // Same effective-duration rule the builder uses, so a speed-ramped clip (whose output
  // length only comes out of the shared time-map) doesn't skew the progress bar.
  const effDur = cbInternal.effDur;
  const totalSec = request.clips.reduce((m, c) => Math.max(m, c.startSec + effDur(c)), 0) || 1;
  const onP = (pct) => e.sender.send('export-progress', pct);

  // ffmpeg refuses to write an output that is ALSO an input ("Output ... same as
  // Input #0 - exiting"). Happens when a clip was imported from the chosen export
  // path (e.g. Downloads\samet.mp4 → export to Downloads\samet.mp4). Render to a
  // sibling temp file, then move it over the target after success.
  const realOut = request.outPath;
  const norm = (p) => { try { return path.resolve(p).toLowerCase(); } catch (_) { return String(p || '').toLowerCase(); } };
  const collide = request.clips.some((c) => c.sourcePath && norm(c.sourcePath) === norm(realOut));
  if (collide) {
    request = { ...request, outPath: path.join(path.dirname(realOut), '.samet-export-' + Date.now() + path.extname(realOut)) };
  }

  // A stream copy is only frame-exact when every cut lands on a source keyframe (the
  // concat demuxer's inpoint otherwise rewinds to the preceding keyframe and leaks that
  // whole GOP into the output). Probing keyframes costs one ffprobe per distinct source,
  // so only spend it when nothing ELSE already forces a re-encode.
  // Also skip it once the project is big: a montage's cuts effectively never all land
  // on keyframes, so on a long timeline the scan reads every source end to end and the
  // answer is "re-encode" anyway. That scan happens before the first progress event, so
  // paying it for nothing looks exactly like an export that never starts.
  if (!needsReencode(request, { ignoreCutAlignment: true }) && mediaClipCount(request) < SEGMENT_MIN_CLIPS) {
    const sourceKeyframes = await probeKeyframeMap(FFPROBE(), request.clips.map((c) => c.sourcePath));
    request = { ...request, sourceKeyframes };
  }

  // Stream-copy exports need no encoder — skip detectEncoder (it spawns ffmpeg
  // to list encoders, ~1s) so the fast copy path stays fast / no 0% stall.
  const wantAv1 = !!(request.target && request.target.codec === 'av1');
  let encoder = needsReencode(request)
    ? (wantAv1 ? await detectAv1Encoder(FFMPEG()) : await detectEncoder(FFMPEG()))
    : 'libx264';
  let build = buildArgs(request, encoder);
  let usedEncoder = build.mode === 'copy' ? 'copy' : encoder;
  let note = '';

  // Big timelines go window by window (see renderSegmented). It runs its own per-window
  // software retry, so the decode ladder below is skipped: falling back to a single pass
  // would rebuild the very command that exhausts memory on this project.
  const segmented = shouldSegment(request, build);
  let r;
  if (segmented) {
    note += `segmented(${mediaClipCount(request)} klip); `;
    r = await renderSegmented(request, encoder, totalSec, onP);
    if (r.segments) note += `${r.segments} pencere; `;
  } else {
    r = await runFfmpeg(FFMPEG(), build, totalSec, onP);
  }

  // The concat-demuxer copy path can mangle VFR / broken-metadata sources (common
  // in game captures) into a ~0-second file. Verify; if broken, re-encode (decode
  // path is robust + normalises to CFR).
  if (r.ok && build.mode === 'copy') {
    const outDur = await probeDurationSec(request.outPath);
    // Only treat as broken when we got a REAL short duration. outDur===0 usually
    // means ffprobe couldn't read duration (some containers) — don't throw away a
    // good, instant copy in that case.
    if (outDur > 0.05 && outDur < totalSec * 0.5) {
      note += `copy-broken(${outDur.toFixed(1)}s)->reencode; `;
      encoder = await detectEncoder(FFMPEG());
      build = buildArgs({ ...request, forceEncode: true }, encoder);
      usedEncoder = encoder;
      r = await runFfmpeg(FFMPEG(), build, totalSec, onP);
    }
  }

  // Decode fallback ladder (HW encoder kept; only the DECODER is downgraded). The first
  // build uses the explicit cuvid decoder (fastest). If a tier fails it's a decode hiccup,
  // not a broken encoder — step down rather than fall straight to a ~100s CPU encode.
  const hwEncoder = /nvenc|qsv|amf/.test(usedEncoder);
  // Tier 1: cuvid failed → generic vendor hwaccel (the previously-proven `-hwaccel cuda`).
  if (!segmented && !r.ok && !r.cancelled && build.mode === 'encode' && hwEncoder) {
    note += `cuvid-failed->hwaccel; `;
    build = buildArgs({ ...request, forceEncode: true, noCuvid: true }, encoder);
    r = await runFfmpeg(FFMPEG(), build, totalSec, onP);
  }
  // Tier 2: HW decode failed → `-hwaccel auto` (still GPU encode).
  if (!segmented && !r.ok && !r.cancelled && build.mode === 'encode' && hwEncoder) {
    note += `${usedEncoder}+hwdecode-failed->auto-decode; `;
    build = buildArgs({ ...request, forceEncode: true, forceAutoDecode: true }, encoder);
    r = await runFfmpeg(FFMPEG(), build, totalSec, onP);
  }

  // Still failing (HW encoder driver issue OR a failed software-fallback decode) → retry
  // with a CPU encoder AND software decode (-hwaccel off). Skip on user-cancel — a kill
  // is not a failure to recover from.
  if (!segmented && !r.ok && !r.cancelled && build.mode === 'encode') {
    const sw = wantAv1 ? 'libsvtav1' : 'libx264';
    note += `${usedEncoder}-failed->${sw}+sw-decode; `;
    build = buildArgs({ ...request, forceEncode: true, noHwaccel: true }, sw);
    usedEncoder = sw;
    r = await runFfmpeg(FFMPEG(), build, totalSec, onP);
  }

  const elapsedMs = Date.now() - t0;
  // r.error is now the extracted fatal line(s), so flatten it to keep one job on one log
  // line, and write the raw stderr tail underneath — that is what a hard case needs.
  const errLine = r.error ? String(r.error).replace(/\s*\n\s*/g, ' | ').slice(0, 300) : '-';
  const line = `[${new Date(t0).toISOString()}] target=${request.target.kind}${request.target.height ? '/' + request.target.height : ''} mode=${build.mode} encoder=${usedEncoder} ${note}ok=${r.ok} elapsed=${(elapsedMs / 1000).toFixed(1)}s err=${errLine}\n`
    + (r.ok || !r.errorRaw ? '' : String(r.errorRaw).split(/\r?\n/).map((l) => '    | ' + l).join('\n') + '\n');
  try { await appendFile(path.join(tmpdir(), 'samet-export.log'), line); } catch (_) {}

  // Move the temp render over the real target (input==output collision case).
  if (r.ok && collide) {
    try { await rm(realOut, { force: true }); await rename(request.outPath, realOut); }
    catch (err) { r = { ok: false, error: 'Çıktı taşınamadı: ' + err.message }; }
  }
  const finalOut = collide ? realOut : request.outPath;

  // Probe the ACTUAL output (true for copy + encode) so the "done" receipt shows
  // real resolution / duration / file size, not the project-canvas guess.
  let meta = {};
  if (r.ok) {
    try { const pr = await probeMedia(FFPROBE(), finalOut); meta = { width: pr.width || 0, height: pr.height || 0, durationSec: pr.durationSec || 0 }; } catch (_) {}
    try { meta.size = statSync(finalOut).size; } catch (_) {}
  }
  return { ...r, encoder: usedEncoder, mode: build.mode, elapsedMs, ...meta };
});

ipcMain.on('cancel-export', () => cancelExport());

// "Klasörde göster" — open Explorer with the exported file selected.
ipcMain.handle('reveal-file', (_e, p) => { if (p) shell.showItemInFolder(p); });

// Active H.264 encoder (h264_nvenc / h264_qsv / h264_amf / libx264) for the topbar
// GPU badge. Cached after first detect so it costs one ffmpeg probe per session.
let _encoderCache = null;
ipcMain.handle('detect-encoder', async () => {
  if (_encoderCache) return _encoderCache;
  try { _encoderCache = await detectEncoder(FFMPEG()); } catch (_) { _encoderCache = 'libx264'; }
  return _encoderCache;
});


// --- Project packaging ------------------------------------------------------
//
// A .samet carries absolute source paths, so sending one to someone else sends nothing
// they can open. Packaging copies the used footage next to the project file and writes
// the project with relative paths, so the whole thing opens anywhere.
//
// The result is a single .zip, chosen through a save dialog, because that is what
// actually gets sent: a folder cannot be dropped into a chat window. It is staged as a
// real folder first and zipped at the end — which also means a failed zip still leaves
// a usable package behind rather than nothing.
//
// The copies are stream copies, snapped to a keyframe, so packaging is lossless and
// runs at disk speed. The renderer plans what to copy (package-plan.js) and rebases the
// clips afterwards; main only does the filesystem and ffmpeg work.

ipcMain.handle('choose-package-zip', async () => {
  const r = await dialog.showSaveDialog({
    title: 'Paketi kaydet',
    defaultPath: 'montaj-paket.zip',
    filters: [{ name: 'Zip arşivi', extensions: ['zip'] }],
  });
  if (r.canceled || !r.filePath) return null;
  return ensureOutputExt(r.filePath, 'zip');
});

/** Staging folder for a package: a sibling of the zip, named after it. */
function packageStagingDir(zipPath) {
  const base = path.basename(zipPath).replace(/\.zip$/i, '') || 'paket';
  return path.join(path.dirname(zipPath), base);
}

ipcMain.handle('package-copy', async (e, zipPath, plan) => {
  resetCancel();
  const staging = packageStagingDir(zipPath);
  const mediaDir = path.join(staging, 'medya');
  try { rmSync(staging, { recursive: true, force: true }); mkdirSync(mediaDir, { recursive: true }); }
  catch (err) { return { error: 'Klasör oluşturulamadı: ' + err.message }; }

  const segs = plan.segments || [];
  const wholes = plan.whole || [];
  const total = segs.length + wholes.length || 1;
  let done = 0;
  const step = () => e.sender.send('package-progress', Math.round((++done / total) * 100));

  const abs = (rel) => path.join(staging, rel.split('/').join(path.sep));

  const segments = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const relPath = packageRelPath(i, s.sourcePath);
    const out = abs(relPath);

    let actualStartSec = null;
    // Only the keyframes around this cut matter, so read a window instead of scanning
    // the whole source — on an 18-minute capture that is seconds instead of minutes.
    const kf = snapDownToKeyframePair(await probeKeyframesNear(FFPROBE(), s.sourcePath, s.startSec), s.startSec);
    if (kf) {
      // Seek on the keyframe's PTS, rebase on its DTS — see packager.js. They differ by
      // the reorder depth, and swapping them either selects the wrong keyframe or puts
      // every clip in the package two frames out.
      const durationSec = s.endSec - kf.dts;
      const r = await runFfmpeg(FFMPEG(), segmentCopyBuild(s.sourcePath, kf.pts, durationSec, out), durationSec, () => {});
      if (r.cancelled) return { cancelled: true };
      if (r.ok) actualStartSec = kf.dts;
    }
    // No keyframe grid, or the cut failed: copy the source whole and shift nothing.
    // Bigger, but a package that is right beats a package that is small.
    if (actualStartSec == null) {
      try { copyFileSync(s.sourcePath, out); actualStartSec = 0; }
      catch (err) { return { error: 'Kopyalanamadı: ' + s.sourcePath + ' — ' + err.message }; }
    }

    segments.push({ relPath, actualStartSec, durationSec: await probeDurationSec(out) });
    step();
  }

  const whole = [];
  for (let i = 0; i < wholes.length; i++) {
    const relPath = packageRelPath(segs.length + i, wholes[i].sourcePath);
    try { copyFileSync(wholes[i].sourcePath, abs(relPath)); }
    catch (err) { return { error: 'Kopyalanamadı: ' + wholes[i].sourcePath + ' — ' + err.message }; }
    whole.push({ relPath });
    step();
  }

  let bytes = 0;
  for (const f of [...segments, ...whole]) {
    try { bytes += statSync(abs(f.relPath)).size; } catch (_) {}
  }
  return { staging, segments, whole, bytes };
});

/** PowerShell string literal: single-quoted, with internal quotes doubled. */
function psLiteral(s) { return `'${String(s).replace(/'/g, "''")}'`; }

/**
 * Zip the staged folder. NoCompression because the payload is already-compressed video —
 * deflating it again costs minutes and saves nothing. Windows PowerShell is used rather
 * than a bundled zip library: the app is Windows-only and Compress-Archive is always there.
 */
function zipDirectory(dir, zipPath) {
  return new Promise((resolve) => {
    execFile('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command',
        `Compress-Archive -Path ${psLiteral(dir)} -DestinationPath ${psLiteral(zipPath)} -CompressionLevel NoCompression -Force`],
      { maxBuffer: 8 * 1024 * 1024 },
      (err, _out, stderr) => resolve(err ? { ok: false, error: String(stderr || err.message).trim() } : { ok: true }));
  });
}

ipcMain.handle('package-finish', async (_e, zipPath, staging, content) => {
  try { await writeFile(path.join(staging, 'proje.samet'), content, 'utf8'); }
  catch (err) { return { ok: false, error: 'Proje yazılamadı: ' + err.message }; }

  try { rmSync(zipPath, { force: true }); } catch (_) {}
  const z = await zipDirectory(staging, zipPath);
  if (!z.ok) {
    // The folder is a working package on its own, so hand that back instead of failing.
    return { ok: true, path: staging, zipped: false, zipError: z.error };
  }
  try { rmSync(staging, { recursive: true, force: true }); } catch (_) {}
  let bytes = 0;
  try { bytes = statSync(zipPath).size; } catch (_) {}
  return { ok: true, path: zipPath, zipped: true, bytes };
});

ipcMain.handle('save-project', async (_e, content) => {
  const r = await dialog.showSaveDialog({ defaultPath: 'proje.samet', filters: [{ name: 'Samet Projesi', extensions: ['samet'] }] });
  if (r.canceled || !r.filePath) return { ok: false };
  try { await writeFile(r.filePath, content, 'utf8'); return { ok: true, path: r.filePath }; }
  catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('open-project', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Samet Projesi', extensions: ['samet'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  try { const content = await readFile(r.filePaths[0], 'utf8'); return { path: r.filePaths[0], content }; }
  catch (e) { return { error: e.message }; }
});

ipcMain.handle('analyze-audio', async (_e, src) => {
  const out = path.join(tmpdir(), 'samet-pcm-' + Date.now() + '-' + Math.floor(performance.now()) + '.raw');
  const ok = await new Promise((res) => {
    execFile(FFMPEG(), ['-y', '-i', src, '-vn', '-f', 'f32le', '-ac', '1', '-ar', '22050', out], (err) => res(!err));
  });
  if (!ok) return null;
  try {
    const buf = await readFile(out);
    await rm(out, { force: true });
    // Reduce to peaks HERE (was shipped raw over IPC: ~5MB/min). new Uint8Array(buf)
    // gives a fresh 4-byte-aligned copy (Buffer.slice would be an unaligned view).
    const peaks = reducePeaks(new Uint8Array(buf), 900);
    return { sampleRate: 22050, peaks };
  } catch (e) {
    return null;
  }
});
