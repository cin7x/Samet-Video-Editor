// packager.js — cutting the pieces of source a shared project has to carry.
//
// The cut is a stream copy, so packaging costs no quality and runs at disk speed rather
// than encode speed. That only works if the copy begins on a keyframe, and getting the
// bookkeeping right takes two different numbers from that keyframe:
//
//   seekSec  — the keyframe's PTS. `-ss` is read in presentation terms and lands on the
//              last keyframe whose PTS is at or before it. Handing it the DTS instead
//              silently selects the PREVIOUS keyframe (measured: asking for 5.933 when
//              the wanted keyframe sits at pts 6.0 started the copy at 4.0).
//   offset   — the same keyframe's DTS, which is what `-avoid_negative_ts make_zero`
//              subtracts, and therefore the source time the copied file's first frame
//              really corresponds to. The caller rebases every clip by it.
//
// The two differ by the B-frame reorder depth — 0.0667s on a 30fps capture, exactly two
// frames — so treating them as interchangeable puts a packaged project out of sync in a
// way nobody notices until they look closely.

/**
 * Copy one stretch of a source into its own file, without re-encoding.
 *
 * @param sourcePath          file to copy from
 * @param seekSec             keyframe PTS to start at
 * @param durationSec         how much to copy, counted from the copy's own start
 * @param outPath             file to write
 *
 * Shape matches what runFfmpeg takes, so packaging reuses the same runner, progress
 * parsing and cancellation as an export.
 */
export function segmentCopyBuild(sourcePath, seekSec, durationSec, outPath) {
  return {
    mode: 'copy',
    concatListContent: null,
    args: [
      '-y',
      // Before -i: seek by index instead of decoding the head. On an 18-minute capture
      // that is the difference between instant and a minute per segment.
      '-ss', String(seekSec),
      '-i', sourcePath,
      // -t, not -to: the duration is counted from the seek point, while -to would be
      // read against the source clock and cut the copy short by the seek amount.
      '-t', String(durationSec),
      '-map', '0:v:0',
      '-map', '0:a?',        // a source with no audio must not fail the copy
      '-c', 'copy',
      // Rebase to zero, or the copy keeps the source's timestamps and every player
      // thinks the file begins at seekSec.
      '-avoid_negative_ts', 'make_zero',
      '-progress', 'pipe:1', '-nostats',
      outPath,
    ],
  };
}
