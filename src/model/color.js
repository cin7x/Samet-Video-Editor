// color.js — shared color-grade helpers.
// Preview uses cssColorFilter (live); export builds the ffmpeg eq/colorbalance
// chain in command-builder from the same fields. Keep the two in sync.

export function isColorDefault(c) {
  if (!c) return true;
  return (c.brightness ?? 100) === 100
    && (c.contrast ?? 100) === 100
    && (c.saturation ?? 100) === 100
    && (c.temp ?? 0) === 0;
}

// CSS filter string for the preview (and panel mini-card). 'none' when default.
export function cssColorFilter(c) {
  if (!c || isColorDefault(c)) return 'none';
  const b = c.brightness ?? 100, ct = c.contrast ?? 100, s = c.saturation ?? 100, t = c.temp ?? 0;
  let f = `brightness(${b}%) contrast(${ct}%) saturate(${s}%)`;
  if (t > 0) f += ` sepia(${(t / 100 * 0.4).toFixed(2)})`;
  else if (t < 0) f += ` hue-rotate(${Math.round(t * 0.35)}deg)`;
  return f;
}
