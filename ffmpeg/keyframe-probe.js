// keyframe-probe.js — source keyframe (I-frame) positions, used to decide whether a
// trim can be stream-copied exactly.
//
// The concat demuxer's `inpoint` rewinds to the keyframe at or before the requested
// time and passes every packet from there on, so a cut that does not land ON a keyframe
// leaks the whole preceding GOP into the output (measured on a 15s h264 source with a
// 4s GOP: inpoint 3 produced a 13.1s file whose first 3 seconds were the trimmed-away
// head). Knowing the keyframe grid lets `needsReencode` keep the instant copy path for
// cuts that ARE aligned and fall back to a re-encode for the rest.
import { execFile } from 'node:child_process';

/**
 * Parse `ffprobe -skip_frame nokey -show_entries frame=pts_time -of csv=p=0` output.
 * One pts per line; the csv writer leaves a trailing comma on some lines and containers
 * without a pts emit "N/A". Returns ascending seconds.
 */
export function parseKeyframeTimes(stdout) {
  return String(stdout || '')
    .split(/\r?\n/)
    .map((l) => parseFloat(l.replace(/,/g, '').trim()))
    .filter((n) => isFinite(n))
    .sort((a, b) => a - b);
}

/**
 * Parse `packet=pts_time,dts_time,flags` rows into the keyframes among them,
 * as { pts, dts } ascending by pts.
 *
 * Packaging needs both numbers. A cut is chosen against the PTS — that is where the
 * picture is — but a stream copy is rebased on the first packet's DTS
 * (-avoid_negative_ts make_zero). With B-frames the two differ by the reorder depth:
 * measured on a 30fps h264 capture, 0.0667s, exactly two frames. Rebase a packaged
 * project as if the copy began at the PTS and every clip lands two frames off.
 *
 * Packets, not frames: under `-skip_frame nokey` ffprobe reports a dts belonging to
 * whatever packet it had most recently read, not to the frame it prints. On the test
 * source that made the keyframe at pts 0 claim a dts of 3.93 — two keyframes away.
 */
export function parseKeyframePackets(stdout) {
  return String(stdout || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.split(','))
    .filter((f) => (f[2] || '').includes('K'))
    .map((f) => {
      const pts = parseFloat(f[0]);
      const dts = parseFloat(f[1]);
      return { pts, dts: isFinite(dts) ? dts : pts };
    })
    .filter((p) => isFinite(p.pts))
    .sort((a, b) => a.pts - b.pts);
}

/**
 * Keyframes around `t`, as { pts, dts } pairs. [] on any failure.
 *
 * Reads a window rather than the whole file. Only the last keyframe at or before the
 * cut matters, so scanning an 18-minute capture end to end to find one timestamp is
 * waste — and that waste is what made "Orijinal (kopya)" look like an export that never
 * starts. `-read_intervals` seeks to the keyframe before the window and reads forward.
 */
export function probeKeyframesNear(ffprobePath, file, t, { backSec = 15, spanSec = 20 } = {}) {
  const from = Math.max(0, t - backSec);
  return new Promise((resolve) => {
    execFile(ffprobePath,
      ['-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'packet=pts_time,dts_time,flags', '-of', 'csv=p=0',
        '-read_intervals', `${from}%+${spanSec}`, file],
      { maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => resolve(err ? [] : parseKeyframePackets(stdout)));
  });
}

/**
 * Keyframe pts times of a file's first video stream. Resolves [] on any failure —
 * an empty list simply means "cannot prove a cut is aligned", which the caller
 * treats as re-encode.
 */
export function probeKeyframes(ffprobePath, file) {
  return new Promise((resolve) => {
    execFile(ffprobePath,
      ['-v', 'error', '-skip_frame', 'nokey', '-select_streams', 'v:0',
        '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', file],
      { maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => resolve(err ? [] : parseKeyframeTimes(stdout)));
  });
}

/**
 * Probe every distinct source path once.
 * Returns { [sourcePath]: number[] } for `request.sourceKeyframes`.
 *
 * Bounded concurrency: `-skip_frame nokey` still demuxes the whole file, so this reads
 * every source end to end. Launching one per source at once put N multi-gigabyte scans
 * on a single disk before the export could emit its first progress event - from the
 * outside that is an export that never starts.
 *
 * `probe` is injectable so the bound itself can be tested without spawning ffprobe.
 */
export async function probeKeyframeMap(ffprobePath, paths, { concurrency = 2, probe = probeKeyframes } = {}) {
  const uniq = [...new Set((paths || []).filter(Boolean))];
  const map = {};
  let next = 0;
  const worker = async () => {
    while (next < uniq.length) {
      const p = uniq[next++];
      map[p] = await probe(ffprobePath, p);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, uniq.length)) }, worker));
  return map;
}
