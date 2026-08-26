// themes.js — 5 editor accent themes (Settings → Editör teması).
// Default is an electric blue (not violet): violet-on-black is the generic
// "AI/Clipchamp dark editor" fingerprint, so we lead with a confident signature
// blue and keep violet as one of the alternates.
export const THEMES = [
  { id: 'blue',   label: 'Kobalt',      accent: 'oklch(0.66 0.17 250)', dflt: true },
  { id: 'violet', label: 'Ametist',     accent: 'oklch(0.68 0.15 287)' },
  { id: 'green',  label: 'Zümrüt',      accent: 'oklch(0.77 0.14 162)' },
  { id: 'amber',  label: 'Gün Batımı',  accent: 'oklch(0.78 0.13 64)'  },
  { id: 'coral',  label: 'Mercan',      accent: 'oklch(0.70 0.16 25)'  },
];
export const DEFAULT_ACCENT = THEMES[0].accent;
