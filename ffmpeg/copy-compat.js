// copy-compat.js — may these sources be joined by stream copy?
//
// The copy export runs the concat demuxer with `-c copy`, which writes the FIRST source's
// stream header (codec parameters, H.264 avcC / AV1 av1C) for the whole file. needsReencode
// already compares what the clip metadata knows — codec, size, frame rate, audio presence —
// but two recordings can agree on all of that and still differ in profile, level or
// parameter sets (OBS vs NVIDIA, or two encoder settings). The join then switches stream
// parameters mid-file: desktop ffmpeg copes, the decoders behind WhatsApp and Discord show
// black from that clip on. Audio has the same trap: 44.1 and 48 kHz AAC joined by copy
// plays at the wrong speed.
//
// This reads the real stream headers (probeStreams, header only — no frame scan) and
// insists they match exactly, extradata included.

const VIDEO_FIELDS = ['codec', 'profile', 'level', 'pixFmt', 'width', 'height', 'frameRate', 'extradataHash'];
const AUDIO_FIELDS = ['codec', 'sampleRate', 'channels', 'extradataHash'];

/**
 * metas: probeStreams results, one per distinct source (null = unreadable).
 * Returns null when a stream copy is safe, otherwise a short reason for the export log.
 */
export function copyIncompatibility(metas) {
  if (!metas.length) return null;
  if (metas.some((m) => !m || !m.video)) return 'kaynak okunamadı';
  const first = metas[0];
  for (const m of metas.slice(1)) {
    for (const f of VIDEO_FIELDS) {
      if (m.video[f] !== first.video[f]) return `video ${f}: ${first.video[f]} / ${m.video[f]}`;
    }
    if (!!m.audio !== !!first.audio) return 'ses akışı bazı kaynaklarda yok';
    if (m.audio) {
      for (const f of AUDIO_FIELDS) {
        if (m.audio[f] !== first.audio[f]) return `ses ${f}: ${first.audio[f]} / ${m.audio[f]}`;
      }
    }
  }
  return null;
}
