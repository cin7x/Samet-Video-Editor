// segment-render.js — render a big timeline window by window and assemble one file.
//
// See segment-plan.js for why windows exist (memory, filter cost, command-line length).
// This module owns what happens to them: render each, join them with `-c copy`, mux the
// sound, and check the result.
//
// `-c copy` is only correct when every window is the same kind of stream. Two ways that
// failed in practice, both reproduced with real ffmpeg:
//   - A window that failed on the GPU was retried alone with libx264 — even on an AV1
//     export. The joined AV1 track then carried H.264 packets: dav1d logs "Unknown OBU
//     type" and the picture freezes or goes black from that window on, while ffmpeg exits
//     0 and the app said "done". On an H.264 export the profile switched Main→High at the
//     seam, which the decoders behind WhatsApp and Discord show as a black screen.
//   - Window WAVs came out at whatever rate their sources had (a silent window 44.1 kHz,
//     game footage 48 kHz), and the joined track played at the wrong speed. Fixed in the
//     command builder (WAV is pinned to 48 kHz stereo); checked again here.
//
// So: a failing window first walks down safer DECODERS with the encoder unchanged (as the
// single-pass ladder does). Only if that is not enough does the encoder change, and then
// every window is re-rendered with it. The segments are probed before the join and the
// finished file after it, and a mismatch is reported instead of handed over as done.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildArgs, _internal } from './command-builder.js';
import { planSegments, windowRequest, windowAudioRequest, segmentConcatBuild, overallPercent } from './segment-plan.js';

// AAC frames are ~21 ms and video frames 8-33 ms; a real desync is far larger than this.
const AV_TOLERANCE_SEC = 0.1;
// A window's picture rounds to whole frames: up to one frame (33 ms at 30 fps) off.
const WINDOW_SLACK_SEC = 0.05;
// Windows are the work; the concat and mux that follow are copies and take seconds.
const RENDER_SHARE = 0.95;

const isHwEncoder = (enc) => /nvenc|qsv|amf/.test(enc);

// Below this many media clips the single pass is left alone — it is simpler and skips the
// concat/mux tail.
export const SEGMENT_MIN_CLIPS = 8;

/**
 * Whether an export goes window by window. MP4 only: the windows are MP4 files joined by
 * stream copy, and a GIF or audio export sent down this path wrote GIF/MP3 data into
 * them and produced nothing usable. Those stay single pass.
 */
export function shouldSegment(request, build) {
  if (build.mode !== 'encode') return false;
  if (!request.target || request.target.kind !== 'mp4') return false;
  return request.clips.filter((c) => c.type !== 'text').length >= SEGMENT_MIN_CLIPS;
}

/** The CPU encoder for the same codec family — an AV1 export must stay AV1. */
export function softwareEncoderFor(encoder) {
  return /av1/.test(encoder) ? 'libsvtav1' : 'libx264';
}

/**
 * Decoder tiers for one encoder, fastest first. Each keeps the encoder, so every window
 * rendered on any tier is the same kind of stream.
 */
function decodeTiers(encoder) {
  if (/nvenc/.test(encoder)) {
    return [
      { label: 'cuvid', opts: {} },
      { label: 'cuda', opts: { noCuvid: true } },
      { label: 'auto-decode', opts: { forceAutoDecode: true } },
      { label: 'sw-decode', opts: { noHwaccel: true } },
    ];
  }
  if (isHwEncoder(encoder)) {
    return [
      { label: 'hw-decode', opts: {} },
      { label: 'auto-decode', opts: { forceAutoDecode: true } },
      { label: 'sw-decode', opts: { noHwaccel: true } },
    ];
  }
  return [
    { label: 'auto-decode', opts: {} },
    { label: 'sw-decode', opts: { noHwaccel: true } },
  ];
}

/** The stream parameters a `-c copy` join needs to agree on. */
function streamKey(v) {
  return [v.codec, v.profile, v.level, v.width, v.height, v.pixFmt, v.frameRate].join('|');
}

/**
 * Check a finished file against what was asked for. Returns null when it is fine,
 * otherwise a sentence (Turkish, shown to the user) saying what is wrong.
 */
export function verifyOutput(meta, { codec, videoSec, audioSec, wantsAudio }) {
  if (!meta || !meta.video) return 'çıktıda görüntü akışı okunamadı.';
  if (codec && meta.video.codec !== codec) {
    return `görüntü codec'i ${meta.video.codec}, beklenen ${codec}.`;
  }
  const v = meta.video.durationSec;
  if (!(Math.abs(v - videoSec) <= AV_TOLERANCE_SEC)) {
    return `görüntü süresi ${fmt(v)} sn, pencerelerin toplamı ${fmt(videoSec)} sn.`;
  }
  if (wantsAudio) {
    if (!meta.audio) return 'çıktıda ses akışı yok.';
    const a = meta.audio.durationSec;
    if (!(Math.abs(a - audioSec) <= AV_TOLERANCE_SEC)) {
      return `ses ${fmt(a)} sn, beklenen ${fmt(audioSec)} sn (görüntü ${fmt(v)} sn) — ses ile görüntü uyuşmuyor.`;
    }
  }
  return null;
}

/**
 * Where the window's sound clips (detached audio, music) end, window-relative. On the last
 * window the single pass lets that sound run past the final picture, so the window's
 * sound must too.
 */
function soundClipEnd(win) {
  const ends = win.clips
    .filter((c) => c.type === 'audio' && !c.muted)
    .map((c) => c.startSec - win.startSec + _internal.effDur(c));
  return ends.length ? Math.max(...ends) : 0;
}

function fmt(n) {
  return Number.isFinite(n) ? n.toFixed(2) : '?';
}

/**
 * Render `request` window by window and assemble the result at request.outPath.
 *
 * deps: { ffmpegPath, run(ffmpegPath, build, sec, onProgress), probe(file) → { video, audio } | null, tmpRoot? }
 * plan: { maxClips, maxWindowSec } for planSegments.
 *
 * Returns { ok:true, segments, notes } | { ok:false, error, notes } | { ok:false, cancelled, notes }.
 * `notes` lists every retry and fallback, for the export log.
 */
export async function renderSegmented(request, encoder, totalSec, onProgress, deps, plan = {}) {
  const { ffmpegPath, run, probe } = deps;
  const notes = [];
  const windows = planSegments(request.clips, {
    maxClips: plan.maxClips ?? 6,
    maxWindowSec: plan.maxWindowSec ?? 60,
  });
  if (!windows.length) return { ok: false, error: 'Dışa aktarılacak klip yok', notes };

  // Whether the single-pass build would have carried audio — reuse its own decision
  // rather than re-deriving the muted/ramp rules here. A segmented export is always an
  // encode, so ask the encode build.
  const wantsAudio = buildArgs({ ...request, forceEncode: true }, encoder).args.includes('[aout]');

  // One frame rate for every window. "Orijinal" resolves from the clips in a build, and
  // a window only holds some of them: a window of 30 fps clips, or one with only an image
  // or nothing at all, came out at its own rate and the joined file changed frame rate
  // mid-stream — playback stutters from that seam on.
  const target = { ...request.target, fps: _internal.resolveFps(request.clips, request.target) };

  const dir = mkdtempSync(path.join(deps.tmpRoot || tmpdir(), 'samet-seg-'));
  const clean = () => { try { rmSync(dir, { recursive: true, force: true }); } catch (_) {} };
  const segPath = (i, ext) => path.join(dir, `seg-${String(i).padStart(4, '0')}.${ext}`);
  const winDur = (w) => w.endSec - w.startSec;
  const fail = (r) => { clean(); return { ...r, ok: false, notes }; };

  // Render every window with one encoder. A window walks down `tiers` until one works.
  const renderPass = async (enc, tiers) => {
    const files = [];
    for (let i = 0; i < windows.length; i++) {
      const file = segPath(i, 'mp4');
      // Every window but the last comes out exactly as long as the window — black where it
      // has nothing to show — or a gap at its end would vanish and every later window
      // would play early. The last ends where its picture ends, as the single pass does.
      const isLast = i === windows.length - 1;
      const sub = { ...windowRequest(request, windows[i], file), target, padVideoToSec: isLast ? 0 : winDur(windows[i]) };
      const report = (p) => onProgress(overallPercent(windows, i, p) * RENDER_SHARE);
      let r;
      for (let t = 0; t < tiers.length; t++) {
        r = await run(ffmpegPath, buildArgs({ ...sub, ...tiers[t].opts }, enc), winDur(windows[i]), report);
        if (r.cancelled) return { ok: false, r };
        if (r.ok) {
          if (t > 0) notes.push(`pencere ${i + 1}: ${tiers[0].label} başarısız -> ${tiers[t].label}`);
          break;
        }
      }
      if (!r.ok) return { ok: false, r, window: i };
      files.push(file);
    }
    return { ok: true, files };
  };

  // Probe the segments; they must agree on everything a stream copy carries over.
  const inspect = async (files) => {
    const metas = [];
    for (let i = 0; i < files.length; i++) {
      const m = await probe(files[i]);
      if (!m || !m.video) return { ok: false, why: `pencere ${i + 1} okunamadı` };
      metas.push(m.video);
    }
    for (let i = 0; i < windows.length - 1; i++) {
      if (Math.abs(metas[i].durationSec - winDur(windows[i])) > WINDOW_SLACK_SEC) {
        return { ok: false, fatal: true, why: `pencere ${i + 1} görüntüsü ${fmt(metas[i].durationSec)} sn, beklenen ${fmt(winDur(windows[i]))} sn` };
      }
    }
    if (new Set(metas.map(streamKey)).size > 1) {
      return { ok: false, why: `pencereler farklı akış parametreleriyle çıktı (${[...new Set(metas.map(streamKey))].join(' / ')})` };
    }
    return { ok: true, metas };
  };

  try {
    let enc = encoder;
    let pass = await renderPass(enc, decodeTiers(enc));
    if (!pass.ok && pass.r.cancelled) return fail(pass.r);
    let info = pass.ok ? await inspect(pass.files) : null;

    // A wrong window length is a bug in the graph, not an encoder problem: re-encoding
    // would only reproduce it.
    if (info && info.fatal) return fail({ error: `Dışa aktarılamadı: ${info.why}` });

    if (!pass.ok || !info.ok) {
      const sw = softwareEncoderFor(encoder);
      const why = !pass.ok ? `pencere ${pass.window + 1}: ${encoder} başarısız` : info.why;
      if (!isHwEncoder(encoder)) {
        return fail(!pass.ok ? pass.r : { error: `Dışa aktarılamadı: ${why}` });
      }
      // Never mix: the encoder changes for every window or for none.
      notes.push(`${why} -> tüm pencereler ${sw}`);
      enc = sw;
      pass = await renderPass(sw, [{ label: 'sw', opts: { noHwaccel: true } }]);
      if (!pass.ok) return fail(pass.r);
      info = await inspect(pass.files);
      if (!info.ok) return fail({ error: `Dışa aktarılamadı: ${info.why}` });
    }

    // Sound, one WAV per window, each padded to the length its picture actually came out
    // at (whole frames), so the seams of the two streams stay together.
    const wavs = [];
    const pads = [];
    if (wantsAudio) {
      for (let i = 0; i < windows.length; i++) {
        const wav = segPath(i, 'wav');
        const picture = info.metas[i].durationSec > 0 ? info.metas[i].durationSec : winDur(windows[i]);
        const pad = i === windows.length - 1 ? Math.max(picture, soundClipEnd(windows[i])) : picture;
        pads.push(pad);
        const areq = { ...windowAudioRequest(request, windows[i], wav), padToSec: pad };
        const r = await run(ffmpegPath, buildArgs(areq, enc), winDur(windows[i]), () => {});
        if (!r.ok) return fail(r);
        wavs.push(wav);
      }
      const formats = [];
      for (const w of wavs) {
        const m = await probe(w);
        formats.push(m && m.audio ? `${m.audio.sampleRate}Hz/${m.audio.channels}ch` : '?');
      }
      if (new Set(formats).size > 1) {
        return fail({ error: `Dışa aktarılamadı: ses pencereleri farklı formatta (${[...new Set(formats)].join(' / ')})` });
      }
    }

    const videoOnlyOut = wantsAudio ? path.join(dir, 'video.mp4') : request.outPath;
    let r = await run(ffmpegPath, segmentConcatBuild(pass.files, videoOnlyOut), totalSec, () => {});
    if (!r.ok) return fail(r);

    if (wantsAudio) {
      const wav = path.join(dir, 'audio.wav');
      r = await run(ffmpegPath, segmentConcatBuild(wavs, wav), totalSec, () => {});
      if (!r.ok) return fail(r);
      // The one place sound is encoded. No -shortest: every window was padded to its
      // picture, so the streams already match — and the check below reports it if not.
      r = await run(ffmpegPath, {
        mode: 'encode',
        args: ['-y', '-i', videoOnlyOut, '-i', wav,
          '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
          '-progress', 'pipe:1', '-nostats', request.outPath],
      }, totalSec, () => {});
      if (!r.ok) return fail(r);
    }

    const problem = verifyOutput(await probe(request.outPath), {
      codec: info.metas[0].codec,
      videoSec: info.metas.reduce((s, m) => s + m.durationSec, 0),
      audioSec: pads.reduce((s, p) => s + p, 0),
      wantsAudio,
    });
    if (problem) return fail({ error: `Dışa aktarma doğrulanamadı — ${problem} Dosya bozuk olabilir.` });

    onProgress(100);
    clean();
    return { ok: true, segments: windows.length, notes };
  } catch (err) {
    return fail({ error: String(err && err.message || err) });
  }
}
