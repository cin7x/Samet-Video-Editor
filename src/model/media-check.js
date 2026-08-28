// media-check.js — reporting clips whose source file is not where the project says.
//
// A .samet project stores absolute source paths, so one opened on another machine finds
// nothing. Nothing checked for that: the timeline drew named but empty clips (the
// filmstrip ffmpeg failed silently) and the first real signal was an export dying deep
// inside ffmpeg with "Error opening input: No such file or directory" — a message that
// sent one user hunting through the image they had just added.

/** Every distinct source path on the timeline. Text clips have no file. */
export function distinctSources(clips) {
  return [...new Set((clips || []).filter((c) => c && c.sourcePath).map((c) => c.sourcePath))];
}

/**
 * User-facing text for a set of missing sources.
 *
 * File names only: a dialog listing a dozen full Windows paths is unreadable, and the
 * name is what the person recognises. Capped, because a project that lost its media
 * usually lost all of it.
 */
export function missingMediaMessage(missing, { max = 5 } = {}) {
  const list = (missing || []).filter(Boolean);
  if (!list.length) return '';
  const names = list.map((p) => String(p).split(/[\\/]/).pop());
  const rest = names.length - max;
  return `${names.length} dosya bulunamadı:\n`
    + names.slice(0, max).join('\n')
    + (rest > 0 ? `\n… ve ${rest} dosya daha` : '');
}
