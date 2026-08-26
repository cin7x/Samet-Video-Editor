// src/ui/icons.js — clean 1.7px line-icon set ported from the Samet redesign.
// Usage: icon('play') -> '<svg ...>' string.

const S = 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"';

const PATHS = {
  import:    `<path d="M12 15V3" ${S}/><path d="m7 8 5-5 5 5" ${S}/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" ${S}/>`,
  export:    `<path d="M12 3v12" ${S}/><path d="m7 10 5 5 5-5" ${S}/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" ${S}/>`,
  play:      `<path d="M6 4.5v15l13-7.5z" fill="currentColor"/>`,
  pause:     `<rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor"/>`,
  skipStart: `<path d="M6 5v14" ${S}/><path d="M19 5 9 12l10 7z" fill="currentColor"/>`,
  skipEnd:   `<path d="M18 5v14" ${S}/><path d="M5 5l10 7-10 7z" fill="currentColor"/>`,
  split:     `<path d="M12 3v6m0 6v6" ${S}/><circle cx="12" cy="12" r="2.4" ${S}/>`,
  duplicate: `<rect x="9" y="9" width="11" height="11" rx="2" ${S}/><path d="M5 15V5a2 2 0 0 1 2-2h8" ${S}/>`,
  trash:     `<path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2m2 0v12a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V7" ${S}/>`,
  eye:       `<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" ${S}/><circle cx="12" cy="12" r="3" ${S}/>`,
  eyeOff:    `<path d="M3 3l18 18" ${S}/><path d="M10.6 6.2A9.7 9.7 0 0 1 12 5c6.5 0 10 7 10 7a16.8 16.8 0 0 1-3.4 4.1M6.3 6.4A16.7 16.7 0 0 0 2 12s3.5 7 10 7a9.6 9.6 0 0 0 4.2-.95" ${S}/><path d="M9.5 9.7A3 3 0 0 0 14.3 14.5" ${S}/>`,
  lock:      `<rect x="5" y="11" width="14" height="9" rx="2" ${S}/><path d="M8 11V8a4 4 0 0 1 8 0v3" ${S}/>`,
  lockOpen:  `<rect x="5" y="11" width="14" height="9" rx="2" ${S}/><path d="M8 11V8a4 4 0 0 1 7.5-1.5" ${S}/>`,
  fit:       `<rect x="4" y="7" width="16" height="10" rx="1.5" ${S}/><path d="M4 4h16M4 20h16" ${S} opacity="0.5"/>`,
  fill:      `<rect x="4" y="4" width="16" height="16" rx="1.5" ${S}/>`,
  crop:      `<path d="M6 2v16h16M2 6h16v16" ${S}/>`,
  plus:      `<path d="M12 5v14M5 12h14" ${S}/>`,
  minus:     `<path d="M5 12h14" ${S}/>`,
  zoomIn:    `<circle cx="11" cy="11" r="7" ${S}/><path d="m20 20-3-3M11 8v6M8 11h6" ${S}/>`,
  zoomOut:   `<circle cx="11" cy="11" r="7" ${S}/><path d="m20 20-3-3M8 11h6" ${S}/>`,
  volume:    `<path d="M11 5 6 9H3v6h3l5 4z" ${S}/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" ${S}/>`,
  mute:      `<path d="M11 5 6 9H3v6h3l5 4z" ${S}/><path d="m22 9-6 6M16 9l6 6" ${S}/>`,
  detach:    `<path d="M5 9v6M9 6v12M13 9v6" ${S}/><path d="M18 4v9m0 0 3-3m-3 3-3-3" ${S}/>`,
  speed:     `<path d="M12 21a9 9 0 1 1 0-18 9 9 0 0 1 0 18z" ${S} opacity="0.45"/><path d="M12 12 16 8" ${S}/><circle cx="12" cy="12" r="1.4" fill="currentColor"/>`,
  transition:`<path d="M3 12h7m4 0h7" ${S}/><path d="M10 7l4 5-4 5z" fill="currentColor"/>`,
  music:     `<path d="M9 18V5l11-2v13" ${S}/><circle cx="6" cy="18" r="3" ${S}/><circle cx="17" cy="16" r="3" ${S}/>`,
  video:     `<rect x="3" y="6" width="13" height="12" rx="2" ${S}/><path d="m16 10 5-3v10l-5-3z" ${S}/>`,
  image:     `<rect x="3" y="4" width="18" height="16" rx="2" ${S}/><circle cx="9" cy="10" r="1.6" ${S}/><path d="m4 18 5-5 4 4 3-3 4 4" ${S}/>`,
  close:     `<path d="M6 6l12 12M18 6 6 18" ${S}/>`,
  film:      `<rect x="3" y="4" width="18" height="16" rx="2" ${S}/><path d="M3 9h18M3 15h18M8 4v16M16 4v16" ${S} opacity="0.6"/>`,
  gif:       `<rect x="3" y="6" width="18" height="12" rx="2" ${S}/><path d="M9 10.5a2 2 0 1 0 0 3h1v-1.5M13 10v4M16.5 10H19m-2.5 2.2h2" ${S}/>`,
  cursor:    `<path d="M5 3l6 18 2.5-7.5L21 11z" ${S}/>`,
  undo:      `<path d="M9 14 4 9l5-5" ${S}/><path d="M4 9h11a5 5 0 0 1 0 10h-3" ${S}/>`,
  redo:      `<path d="m15 14 5-5-5-5" ${S}/><path d="M20 9H9a5 5 0 0 0 0 10h3" ${S}/>`,
  maximize:     `<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M3 16v3a2 2 0 0 0 2 2h3" ${S}/>`,
  loop:         `<path d="M17 2l4 4-4 4" ${S}/><path d="M3 11V9a4 4 0 0 1 4-4h14" ${S}/><path d="M7 22l-4-4 4-4" ${S}/><path d="M21 13v2a4 4 0 0 1-4 4H3" ${S}/>`,
  chevronLeft:  `<path d="M15 6l-6 6 6 6" ${S}/>`,
  chevronRight: `<path d="M9 6l6 6-6 6" ${S}/>`,
  blade:     `<path d="M4 4c5 2 9 6 12 12" ${S}/><circle cx="6" cy="18" r="2.6" ${S}/><path d="m13 13 7 7" ${S}/><path d="M9.5 9.5 20 4" ${S} opacity="0.5"/>`,
  magnet:    `<path d="M6 4v7a6 6 0 0 0 12 0V4" ${S}/><path d="M6 4h4v7a2 2 0 0 0 4 0V4h4" ${S}/><path d="M6 4H10M14 4h4" ${S}/>`,
  marker:    `<path d="M6 3v18" ${S}/><path d="M6 4h11l-2.5 3.5L17 11H6" ${S}/>`,
  fitWidth:  `<path d="M3 12h18" ${S}/><path d="m7 8-4 4 4 4M17 8l4 4-4 4" ${S}/>`,
  fitSelection: `<rect x="9.5" y="5" width="5" height="14" rx="1" ${S}/><path d="m3 8 3.5 4L3 16M21 8l-3.5 4 3.5 4" ${S}/>`,
  scissors:  `<circle cx="6" cy="6" r="2.6" ${S}/><circle cx="6" cy="18" r="2.6" ${S}/><path d="M8.5 7.5 20 18M8.5 16.5 20 6" ${S}/>`,
  check:     `<path d="M5 12.5 10 17 19 7" ${S}/>`,
  gear:      `<circle cx="12" cy="12" r="3.2" ${S}/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8" ${S}/>`,
  globe:     `<circle cx="12" cy="12" r="9" ${S}/><path d="M3 12h18M12 3c2.5 2.5 2.5 15 0 18M12 3c-2.5 2.5-2.5 15 0 18" ${S}/>`,
  keyboard:  `<rect x="2.5" y="6" width="19" height="12" rx="2.5" ${S}/><path d="M6 9.5h.01M9 9.5h.01M12 9.5h.01M15 9.5h.01M18 9.5h.01M6 12.5h.01M9 12.5h.01M18 12.5h.01M8 15.5h8" ${S}/>`,
  reset:     `<path d="M3 12a9 9 0 1 0 3-6.7L3 8" ${S}/><path d="M3 4v4h4" ${S}/>`,
};

export function icon(name, size = 18) {
  const inner = PATHS[name] || '';
  return `<svg class="ico" viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${inner}</svg>`;
}
