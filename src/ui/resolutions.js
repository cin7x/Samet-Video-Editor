const PRESETS = [
  { label: '4K', height: 2160 },
  { label: '1080p', height: 1080 },
  { label: '720p', height: 720 },
  { label: '480p', height: 480 }
];
export function availableResolutions(sourceHeight) {
  return PRESETS.map((p) => ({ ...p, locked: p.height > sourceHeight }));
}
