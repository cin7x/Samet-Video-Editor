import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _internal } from './command-builder.js';

export function parseProgress(line, totalSec) {
  if (line.trim() === 'progress=end') return 100;
  const m = line.match(/^out_time_ms=(\d+)/);
  if (!m) return null;
  const sec = Number(m[1]) / 1_000_000;          // microseconds -> seconds
  if (!totalSec) return null;
  return Math.min(100, Math.round((sec / totalSec) * 100));
}

// ffmpeg writes a full banner block per input to stderr, so a raw tail of a many-input
// export is almost entirely input headers — the one line that says WHY the run died
// scrolls out of view. A 53-input project surfaced webp input headers in the error
// dialog while the real cause ("Unable to choose an output format") sat below the fold,
// and the user blamed the image they had just added. Lead with the fatal lines instead.
const FATAL_RE = /(Unable to choose an output format|Error initializing the muxer|Error opening output|Error opening input|No space left on device|Permission denied|Invalid argument|No such file or directory|does not contain any stream|Unknown encoder|Unknown decoder|Error while opening encoder|Cannot open|Could not open|Invalid data found|moov atom not found|Impossible to convert|Filter .* has an unconnected output|Error reinitializing filters)/i;

// "Stream specifier ':a' in filtergraph description <the whole graph> matches no streams."
// The graph asked a source for a stream it doesn't have (e.g. `[0:a]` from a video recorded
// without sound). The line embeds the entire graph — thousands of characters on a real
// project — and runFfmpeg keeps only the last 4000 characters of stderr, so its head is
// often already gone and only "... matches no streams." survives. Matching on that end,
// the line is rebuilt as words a person can act on plus the short ffmpeg form.
const NO_STREAM_RE = /matches no streams/i;
function explainNoStream(line) {
  const spec = (line.match(/Stream specifier '([^']*)'/) || [])[1];
  const kind = (spec || '').replace(/^:/, '')[0];
  const what = kind === 'a' ? 'ses' : kind === 'v' ? 'görüntü' : null;
  const lead = what
    ? `Kaynak dosyalardan birinde ${what} akışı yok, dışa aktarma onu okuyamadı.`
    : 'Kaynak dosyalardan biri beklenen akışı içermiyor.';
  return `${lead} (ffmpeg: stream specifier ${spec != null ? `'${spec}' ` : ''}matches no streams)`;
}

/**
 * Reduce ffmpeg stderr to the lines that explain the failure.
 * Falls back to the raw tail when nothing matches, so an unrecognised failure is never
 * swallowed. Keeps the FIRST matches — the root cause precedes its consequences
 * ("unable to choose a format" -> "muxer init failed" -> "error opening output files").
 */
export function summarizeFfmpegError(stderr, tailLen = 800) {
  const raw = String(stderr == null ? '' : stderr);
  const hits = [];
  for (const line of raw.split(/\r?\n/)) {
    const l = line.trim();
    if (!l) continue;
    if (NO_STREAM_RE.test(l)) {
      const why = explainNoStream(l);
      if (!hits.includes(why)) hits.push(why);
      continue;
    }
    if (!FATAL_RE.test(l)) continue;
    const clean = l.replace(/^\[[^\]]*@[^\]]*\]\s*/, '');   // drop "[AVFormatContext @ 0x..]"
    if (!hits.includes(clean)) hits.push(clean);
  }
  return hits.length ? hits.slice(0, 3).join('\n') : raw.slice(-tailLen).trim();
}

let current = null;
let cancelled = false;

// Reset the cancel latch at the start of each export job (call before the first
// runFfmpeg). Without this, a cancel from a previous job would suppress the next one.
export function resetCancel() { cancelled = false; }

export function runFfmpeg(ffmpegPath, build, totalSec, onProgress) {
  return new Promise((resolve) => {
    let args = build.args;
    let tmp = null;
    if (build.mode === 'copy' && build.concatListContent) {
      tmp = mkdtempSync(path.join(tmpdir(), 'samet-'));
      const listPath = path.join(tmp, 'list.txt');
      writeFileSync(listPath, build.concatListContent, 'utf8');
      args = args.map((a) => (a === _internal.CONCAT_PLACEHOLDER ? listPath : a));
    }
    // Text-clip overlays: write each clip's text to a UTF-8 temp file and swap its token
    // inside the filter_complex with the file path (forward slashes + escaped drive colon,
    // as drawtext's option parser demands). textfile= keeps the text 100% literal.
    if (build.textFiles && build.textFiles.length) {
      tmp = tmp || mkdtempSync(path.join(tmpdir(), 'samet-'));
      const subs = build.textFiles.map((tf, i) => {
        const p = path.join(tmp, `t${i}.txt`);
        writeFileSync(p, tf.content, 'utf8');
        return { token: tf.token, esc: p.replace(/\\/g, '/').replace(/:/g, '\\:') };
      });
      args = args.map((a) => {
        if (typeof a !== 'string') return a;
        let s = a;
        for (const { token, esc } of subs) s = s.split(token).join(esc);
        return s;
      });
    }
    const proc = spawn(ffmpegPath, args);
    current = proc;
    let stderr = '';
    proc.stdout.on('data', (d) => {
      for (const line of d.toString().split('\n')) {
        const p = parseProgress(line, totalSec);
        if (p != null && onProgress) onProgress(p);
      }
    });
    proc.stderr.on('data', (d) => { stderr += d.toString(); if (stderr.length > 4000) stderr = stderr.slice(-4000); });
    proc.on('close', (code) => {
      if (tmp) rmSync(tmp, { recursive: true, force: true });
      current = null;
      // User-cancelled → report it so the orchestrator skips its retry/fallback chain
      // (otherwise killing the GPU encoder just triggers a fresh CPU encode → "cancel
      // doesn't cancel" + a second process the user can't see).
      if (cancelled) { resolve({ ok: false, cancelled: true, error: 'İptal edildi' }); return; }
      if (code === 0) resolve({ ok: true });
      else resolve({ ok: false, error: summarizeFfmpegError(stderr), errorRaw: stderr.slice(-800) });
    });
    proc.on('error', (e) => {
      current = null;
      if (cancelled) { resolve({ ok: false, cancelled: true, error: 'İptal edildi' }); return; }
      resolve({ ok: false, error: e.message });
    });
  });
}

export function cancelExport() {
  cancelled = true;
  if (current) { try { current.kill('SIGKILL'); } catch (_) {} current = null; }
}
