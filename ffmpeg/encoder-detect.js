import { execFile } from 'node:child_process';

export function parseEncoders(stdout) {
  const set = new Set();
  for (const line of stdout.split('\n')) {
    // ffmpeg -encoders rows: " V..... name  Description"
    const m = line.match(/^\s[VAS][.A-Z]{5}\s+(\S+)/);
    if (m) set.add(m[1]);
  }
  return set;
}

export function pickVideoEncoder(encoders) {
  for (const enc of ['h264_nvenc', 'h264_amf', 'h264_qsv']) {
    if (encoders.has(enc)) return enc;
  }
  return 'libx264';
}

export function pickAv1Encoder(encoders) {
  for (const enc of ['av1_nvenc', 'av1_qsv', 'av1_amf']) {
    if (encoders.has(enc)) return enc;
  }
  return 'libsvtav1'; // software fallback (present in our build)
}

let cached = null;
export function detectEncoder(ffmpegPath) {
  if (cached) return Promise.resolve(cached);
  return new Promise((resolve) => {
    execFile(ffmpegPath, ['-hide_banner', '-encoders'], (err, stdout) => {
      // Don't cache on a transient error — retry next export instead of being
      // stuck on slow CPU encoding for the whole session.
      if (err) return resolve('libx264');
      cached = pickVideoEncoder(parseEncoders(stdout));
      resolve(cached);
    });
  });
}

let cachedAv1 = null;
export function detectAv1Encoder(ffmpegPath) {
  if (cachedAv1) return Promise.resolve(cachedAv1);
  return new Promise((resolve) => {
    execFile(ffmpegPath, ['-hide_banner', '-encoders'], (err, stdout) => {
      if (err) return resolve('libsvtav1');
      cachedAv1 = pickAv1Encoder(parseEncoders(stdout));
      resolve(cachedAv1);
    });
  });
}
