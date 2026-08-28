export const RATIOS = ['16:9', '9:16', '1:1', '4:5', '4:3'];
const MAP = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '1:1':  { width: 1080, height: 1080 },
  '4:5':  { width: 1080, height: 1350 },
  '4:3':  { width: 1440, height: 1080 },
};
export function outputDims(ratio) { return MAP[ratio] || MAP['16:9']; }
export function ratioToCss(ratio) { const [a, b] = (ratio || '16:9').split(':'); return `${a}/${b}`; }

// Snap a source's pixel dimensions to the closest preset ratio (by aspect, log-space so
// landscape/portrait are compared symmetrically). Returns null for invalid dims so the
// caller can skip auto-selecting. Used to auto-pick the output ratio on first import.
export function nearestRatio(w, h) {
  if (!w || !h || w <= 0 || h <= 0) return null;
  const target = Math.log(w / h);
  let best = null, bestDiff = Infinity;
  for (const r of RATIOS) {
    const { width, height } = MAP[r];
    const diff = Math.abs(Math.log(width / height) - target);
    if (diff < bestDiff) { bestDiff = diff; best = r; }
  }
  return best;
}

/**
 * Force `ext` onto an export path.
 *
 * ffmpeg picks the muxer from the output filename's extension alone — the command
 * builder never passes `-f` — so a path the user typed without one dies with
 * "Unable to choose an output format", and one with the wrong extension silently
 * targets the wrong container. The save dialog's `filters` normally supply a default
 * extension on Windows, but that only covers the empty case, and only there.
 *
 * Appends rather than replaces: no text the user typed is ever thrown away
 * ("clip.2024" → "clip.2024.mp4"). A leading dot is not an extension.
 */
export function ensureOutputExt(filePath, ext) {
  if (!filePath) return filePath;
  const want = String(ext || '').replace(/^\./, '').toLowerCase();
  if (!want) return filePath;
  const name = String(filePath).split(/[\\/]/).pop() || '';
  const dot = name.lastIndexOf('.');
  const have = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return have === want ? filePath : filePath + '.' + want;
}
