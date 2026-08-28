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
