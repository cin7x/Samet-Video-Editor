const VERSION = 2;

// --- Source paths -----------------------------------------------------------
//
// A .samet has always stored absolute paths, and saving still does exactly that — the
// output is unchanged, field for field. Only READING gained an understanding of a
// relative path, resolved against the folder the .samet itself sits in. That is what
// lets a packaged project (media in a folder beside the project file) open on any
// machine, without changing the format every existing project is written in.
//
// This module runs in the renderer, so node:path is not available.

function isAbsolutePath(p) {
  return /^([A-Za-z]:[\\/]|[\\/][\\/]|\/)/.test(p);
}

/** Join a relative source onto the project folder, in that folder's own separator. */
function joinPath(baseDir, rel) {
  const sep = baseDir.includes('\\') ? '\\' : '/';
  return baseDir.replace(/[\\/]+$/, '') + sep + rel.replace(/[\\/]+/g, sep);
}

function resolveSource(sourcePath, baseDir) {
  if (!sourcePath || !baseDir || isAbsolutePath(sourcePath)) return sourcePath;
  return joinPath(baseDir, sourcePath);
}

/**
 * Project -> .samet JSON string (omits volatile fields: id, thumbnailPath, filmstrip).
 *
 * mapPath rewrites each clip's source on the way out. Its default is identity, so a
 * plain save produces the same bytes it always has; the packager passes a mapper that
 * turns absolute sources into paths relative to the package folder.
 */
export function serialize(project, { mapPath } = {}) {
  const mapSource = (p) => (p && mapPath ? mapPath(p) : p);
  return JSON.stringify({
    version: VERSION,
    outputRatio: project.outputRatio || '16:9',
    tracks: project.tracks.map((t) => ({
      hidden: !!t.hidden, muted: !!t.muted, locked: !!t.locked,
      clips: t.clips.map((c) => ({
        sourcePath: mapSource(c.sourcePath), type: c.type, name: c.name,
        codec: c.codec, width: c.width, height: c.height, fps: c.fps, durationSec: c.durationSec,
        hasAudio: c.hasAudio,
        inSec: c.inSec, outSec: c.outSec, startSec: c.startSec,
        volume: c.volume, speed: c.speed, muted: c.muted, preMuteVolume: c.preMuteVolume,
        fadeIn: c.fadeIn || 0, fadeOut: c.fadeOut || 0,
        brightness: c.brightness, contrast: c.contrast, saturation: c.saturation, temp: c.temp, opacity: c.opacity,
        transform: c.transform, fitMode: c.fitMode, crop: c.crop,
        transitionIn: c.transitionIn ?? null,
        // text-clip fields (only meaningful when type === 'text')
        text: c.text, font: c.font, bold: c.bold, color: c.color,
        outline: c.outline, outlineColor: c.outlineColor, outlineWidth: c.outlineWidth,
        fontFrac: c.fontFrac, cx: c.cx, cy: c.cy,
        keyframes: c.keyframes || {}
      }))
    }))
  }, null, 2);
}

let loadCounter = 0;
/**
 * .samet JSON string -> Project (fresh ids; thumbnail/filmstrip left empty for the
 * renderer to regenerate).
 *
 * baseDir is the folder the .samet was read from. A relative source is resolved against
 * it; an absolute one is passed through untouched, so every project written so far
 * loads exactly as before.
 */
export function deserialize(jsonString, { baseDir } = {}) {
  const data = JSON.parse(jsonString);
  if (!data || data.version !== VERSION) throw new Error('Geçersiz veya uyumsuz .samet dosyası');
  const tracks = (data.tracks || []).map((t) => ({
    id: 'track-load-' + (++loadCounter),
    hidden: !!t.hidden, muted: !!t.muted, locked: !!t.locked,
    clips: (t.clips || []).map((c) => ({
      id: 'clip-load-' + (++loadCounter),
      sourcePath: resolveSource(c.sourcePath, baseDir), type: c.type || 'video',
      name: c.name || (c.sourcePath || '').split(/[\\/]/).pop(),
      codec: c.codec, width: c.width, height: c.height, fps: c.fps, durationSec: c.durationSec,
      hasAudio: c.hasAudio ?? ((c.type || 'video') === 'video' || c.type === 'audio'),
      inSec: c.inSec, outSec: c.outSec, startSec: c.startSec,
      volume: c.volume ?? 1, speed: c.speed ?? 1, muted: !!c.muted, preMuteVolume: c.preMuteVolume ?? 1,
      fadeIn: c.fadeIn ?? 0, fadeOut: c.fadeOut ?? 0,
      brightness: c.brightness ?? 100, contrast: c.contrast ?? 100, saturation: c.saturation ?? 100, temp: c.temp ?? 0, opacity: c.opacity ?? 100,
      transform: c.transform ?? null, fitMode: c.fitMode || 'fit', crop: c.crop ?? null,
      transitionIn: c.transitionIn ?? null,
      text: c.text, font: c.font, bold: c.bold, color: c.color,
      outline: c.outline ?? false, outlineColor: c.outlineColor || '#000000',
      outlineWidth: c.outlineWidth != null ? c.outlineWidth : 0.05,
      fontFrac: c.fontFrac, cx: c.cx, cy: c.cy,
      keyframes: c.keyframes || {},
      thumbnailPath: null, filmstrip: []
    }))
  }));
  return { tracks: tracks.length ? tracks : [{ id: 'track-load-' + (++loadCounter), clips: [] }], selectedClipId: null, selectedClipIds: [], outputRatio: data.outputRatio || '16:9' };
}
