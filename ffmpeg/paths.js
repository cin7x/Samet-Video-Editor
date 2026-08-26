import path from 'node:path';

function binDir({ isPackaged, appDir, resourcesPath }) {
  // Packaged: ffmpeg is unpacked from asar into resources/app.asar.unpacked/resources/ffmpeg
  // Dev: ffmpeg lives in <project>/resources/ffmpeg
  return isPackaged
    ? path.join(resourcesPath, 'app.asar.unpacked', 'resources', 'ffmpeg')
    : path.join(appDir, 'resources', 'ffmpeg');
}

export function resolveFfmpegPath(ctx) { return path.join(binDir(ctx), 'ffmpeg.exe'); }
export function resolveFfprobePath(ctx) { return path.join(binDir(ctx), 'ffprobe.exe'); }
