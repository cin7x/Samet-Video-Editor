import { execFile } from 'node:child_process';

/**
 * The size the picture actually has once it's on screen, which is what every aspect
 * calculation needs. Two stream properties make the coded size lie:
 *   - sample_aspect_ratio: non-square pixels. A 720x480 stream with SAR 32:27 is drawn
 *     16:9 by both the browser and ffmpeg, not 3:2.
 *   - a Display Matrix rotation. ffmpeg's autorotate hands the filter graph the rotated
 *     frames (a 1920x1080 stream tagged rotation=90 arrives as 1080x1920) and Chromium
 *     rotates it in the <video> element too.
 */
function displayDims(v) {
  const w = v.width || 0, h = v.height || 0;
  const [sn, sd] = String(v.sample_aspect_ratio || '1:1').split(':').map(Number);
  const sar = (sn > 0 && sd > 0) ? sn / sd : 1;      // "0:1" = unknown → square pixels
  let dw = Math.round(w * sar), dh = h;
  const rot = (v.side_data_list || [])
    .map((s) => Number(s.rotation))
    .find((n) => isFinite(n) && n !== 0);
  if (rot != null && Math.abs(rot) % 180 === 90) { const t = dw; dw = dh; dh = t; }
  return { width: dw, height: dh };
}

export function parseProbe(jsonString) {
  const data = JSON.parse(jsonString);
  const streams = data.streams || [];
  const v = streams.find((s) => s.codec_type === 'video');
  const a = streams.find((s) => s.codec_type === 'audio');
  const durationSec = parseFloat(data.format?.duration || '0');
  if (v) {
    // avg_frame_rate = actual delivered rate (VFR-accurate); r_frame_rate = base
    // timebase rate (can be 2× for telecine/interlaced). Prefer avg, fall back to r.
    const parseFps = (s) => { const [n, d] = (s || '0/1').split('/').map(Number); return d ? n / d : 0; };
    const rfps = parseFps(v.r_frame_rate);
    const afps = parseFps(v.avg_frame_rate);
    const fps = (afps > 0 && afps < 1000) ? afps : rfps;
    const { width, height } = displayDims(v);
    return {
      type: 'video', codec: v.codec_name, width, height, fps, durationSec, hasAudio: !!a,
      codedWidth: v.width, codedHeight: v.height,
    };
  }
  if (a) {
    return {
      type: 'audio', codec: a.codec_name, width: 0, height: 0, fps: 0, durationSec, hasAudio: true,
      sampleRate: parseInt(a.sample_rate, 10) || 0, channels: a.channels || 0,
    };
  }
  throw new Error('Desteklenmeyen/bozuk medya (akış yok)');
}

export function probeMedia(ffprobePath, file) {
  return new Promise((resolve, reject) => {
    execFile(ffprobePath,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', file],
      (err, stdout) => {
        if (err) return reject(err);
        try { resolve(parseProbe(stdout)); } catch (e) { reject(e); }
      });
  });
}
