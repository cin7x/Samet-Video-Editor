// Text-clip fonts. The app is Windows-only, so we use system fonts that exist on every
// Win10/11 box: `family` is the CSS used in the live preview, `file`/`bold` are the .ttf
// basenames under %WINDIR%\Fonts that the export's drawtext filter loads. Keeping preview
// and export on the SAME typeface is what makes "what you see ≈ what you get".
export const FONTS = {
  segoe:   { label: 'Segoe UI', family: "'Segoe UI', system-ui, sans-serif", file: 'segoeui.ttf', bold: 'segoeuib.ttf' },
  impact:  { label: 'Impact',   family: "Impact, Haettenschweiler, sans-serif", file: 'impact.ttf', bold: 'impact.ttf' },
  arial:   { label: 'Arial',    family: 'Arial, sans-serif',                  file: 'arial.ttf',   bold: 'arialbd.ttf' },
  georgia: { label: 'Georgia',  family: 'Georgia, serif',                     file: 'georgia.ttf', bold: 'georgiab.ttf' },
  consolas:{ label: 'Consolas', family: 'Consolas, ui-monospace, monospace',  file: 'consola.ttf', bold: 'consolab.ttf' },
};

export const DEFAULT_FONT = 'impact';   // montage staple

export function fontCss(key) { return (FONTS[key] || FONTS[DEFAULT_FONT]).family; }
export function fontFileName(key, bold) {
  const f = FONTS[key] || FONTS[DEFAULT_FONT];
  return bold && f.bold ? f.bold : f.file;
}
