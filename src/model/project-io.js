const VERSION = 2;

// Project -> .samet JSON string (omits volatile fields: id, thumbnailPath, filmstrip).
export function serialize(project) {
  return JSON.stringify({
    version: VERSION,
    outputRatio: project.outputRatio || '16:9',
    tracks: project.tracks.map((t) => ({
      hidden: !!t.hidden, muted: !!t.muted, locked: !!t.locked,
      clips: t.clips.map((c) => ({
        sourcePath: c.sourcePath, type: c.type, name: c.name,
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
// .samet JSON string -> Project (fresh ids; thumbnail/filmstrip left empty for the renderer to regenerate).
export function deserialize(jsonString) {
  const data = JSON.parse(jsonString);
  if (!data || data.version !== VERSION) throw new Error('Geçersiz veya uyumsuz .samet dosyası');
  const tracks = (data.tracks || []).map((t) => ({
    id: 'track-load-' + (++loadCounter),
    hidden: !!t.hidden, muted: !!t.muted, locked: !!t.locked,
    clips: (t.clips || []).map((c) => ({
      id: 'clip-load-' + (++loadCounter),
      sourcePath: c.sourcePath, type: c.type || 'video',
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
