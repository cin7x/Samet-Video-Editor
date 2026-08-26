// Downloads a full ffmpeg build (.zip; includes nvenc/qsv/amf) into resources/ffmpeg/
// No 7-Zip needed — extracts via PowerShell Expand-Archive (built into Windows).
// NOTE: gyan.dev only ships the *full* build as .7z (the .zip variant 404s and the
// essentials .zip lacks the hardware encoders), so we use BtbN's full GPL .zip build,
// which Expand-Archive can open and which includes nvenc/qsv/amf.
import { mkdirSync, createWriteStream, rmSync, readdirSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import https from 'node:https';

const DOWNLOAD_URL = 'https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip';
const outDir = path.join(process.cwd(), 'resources', 'ffmpeg');
const archive = path.join(outDir, 'ffmpeg.zip');
const extractDir = path.join(outDir, '_extract');

mkdirSync(outDir, { recursive: true });

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(download(res.headers.location, dest));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const f = createWriteStream(dest);
      f.on('error', reject);
      res.on('error', reject);
      res.pipe(f);
      f.on('finish', () => f.close(resolve));
    });
    req.on('error', reject);
    req.setTimeout(180000, () => req.destroy(new Error('download timeout')));
  });
}

function findFile(dir, name) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { const r = findFile(full, name); if (r) return r; }
    else if (entry.name.toLowerCase() === name) return full;
  }
  return null;
}

console.log('Downloading ffmpeg full build (.zip ~130MB)...');
await download(DOWNLOAD_URL, archive);
console.log('Extracting via PowerShell Expand-Archive...');
rmSync(extractDir, { recursive: true, force: true });
execFileSync('powershell', ['-NoProfile', '-Command',
  `Expand-Archive -LiteralPath '${archive}' -DestinationPath '${extractDir}' -Force`]);
for (const bin of ['ffmpeg.exe', 'ffprobe.exe']) {
  const src = findFile(extractDir, bin);
  if (!src) throw new Error('not found in archive: ' + bin);
  copyFileSync(src, path.join(outDir, bin));
}
rmSync(archive, { force: true });
rmSync(extractDir, { recursive: true, force: true });
console.log('ffmpeg + ffprobe ready in resources/ffmpeg/');
