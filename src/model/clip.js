import { buildSpeedTimemap } from './easing.js';

let counter = 0;
export function createClip(probe, sourcePath, opts = {}) {
  counter += 1;
  const type = opts.type || 'video';
  const durationSec = type === 'image' ? (probe.durationSec || 5) : probe.durationSec;
  return {
    id: 'clip-' + counter,
    sourcePath,
    name: sourcePath.split(/[\\/]/).pop(),
    type,
    codec: probe.codec || (type === 'image' ? 'image' : ''),
    width: probe.width, height: probe.height,
    fps: type === 'video' ? probe.fps : 0,
    // Whether the source carries an audio stream — gates "detach audio".
    // Audio clips are audio by definition; images never; videos per probe.
    hasAudio: type === 'audio' ? true : (type === 'image' ? false : probe.hasAudio !== false),
    durationSec,
    inSec: 0, outSec: durationSec,
    startSec: opts.startSec || 0,
    volume: 1, speed: 1, muted: false, preMuteVolume: 1,
    fadeIn: 0, fadeOut: 0,   // audio fade in/out (seconds) — Ses tab + export afade

    // color grade + opacity (panel Renk/Efekt tabs; applied live in preview + on export)
    brightness: 100, contrast: 100, saturation: 100, temp: 0, opacity: 100,
    detachedAudioId: null,   // set on a video whose audio was split off (runtime link)
    transform: null, fitMode: 'fit', crop: null, thumbnailPath: null, filmstrip: [],
    transitionIn: opts.transitionIn || null,
    keyframes: {},
  };
}
// A text clip — pure overlay, no media source. Position is the text CENTRE as a fraction
// of the output (cx,cy); fontFrac is the font height as a fraction of output HEIGHT, so it
// scales with resolution. Duration is a plain span (no speed), like an image.
export function createTextClip(opts = {}) {
  counter += 1;
  return {
    id: 'clip-' + counter,
    type: 'text',
    name: opts.text || 'Metin',
    text: opts.text || 'Metin',
    font: opts.font || 'impact',
    bold: opts.bold !== undefined ? opts.bold : true,
    color: opts.color || '#ffffff',
    // Outline: per-clip toggle (DEFAULT OFF). Width is a fraction of the font size (em),
    // so preview's -webkit-text-stroke (em) and export's borderw (fontsize*width) match.
    outline: opts.outline !== undefined ? opts.outline : false,
    outlineColor: opts.outlineColor || '#000000',
    outlineWidth: opts.outlineWidth != null ? opts.outlineWidth : 0.05, // fraction of font size (em)
    fontFrac: opts.fontFrac || 0.10,     // 10% of height ≈ 108px @1080
    cx: opts.cx != null ? opts.cx : 0.5, // centre
    cy: opts.cy != null ? opts.cy : 0.5,
    inSec: 0, outSec: opts.durationSec || 3,
    startSec: opts.startSec || 0,
    durationSec: opts.durationSec || 3,
    opacity: 100, speed: 1, muted: false, hasAudio: false,
    // unused-but-present so generic clip code (panel/preview/io) never hits undefined
    sourcePath: null, codec: 'text', width: 0, height: 0, fps: 0,
    volume: 1, brightness: 100, contrast: 100, saturation: 100, temp: 0,
    transform: null, fitMode: 'fit', crop: null, transitionIn: null,
    thumbnailPath: null, filmstrip: [], keyframes: {},
  };
}

export function effectiveDuration(clip) {
  const span = clip.outSec - clip.inSec;
  const _spk = clip.keyframes && clip.keyframes.speed;
  if (clip.type !== 'image' && clip.type !== 'text' && _spk && _spk.length)
    return buildSpeedTimemap(_spk, clip.outSec - clip.inSec).outDur;
  return (clip.type === 'image' || clip.type === 'text') ? span : span / (clip.speed || 1);
}
// Note: audio clips use the speed path (type !== 'image'), so effectiveDuration
// correctly applies speed adjustment to audio clips.
export function clipEnd(clip) { return clip.startSec + effectiveDuration(clip); }
