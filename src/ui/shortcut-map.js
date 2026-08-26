// shortcut-map.js — remappable keyboard shortcuts for the 10 editor actions.
// The other shortcuts (arrows, set-in/out, save/open, copy/paste, split=C,
// detach=Shift+S, zoom, deselect) stay fixed in shortcuts.js. These 10 are
// user-rebindable via the Settings → Kısayol editörü, persisted to localStorage.

const LS_KEY = 'samet-shortcuts';

// design action id -> default combo (combo = parts joined by '+', Mod=Ctrl/⌘)
export const DEFAULTS = {
  play: 'Space', home: 'Home', select: 'V', blade: 'B', snap: 'S',
  marker: 'M', duplicate: 'Mod+D', del: 'Delete', undo: 'Mod+Z', redo: 'Mod+Shift+Z',
};
export const ORDER = ['play', 'home', 'select', 'blade', 'snap', 'marker', 'duplicate', 'del', 'undo', 'redo'];

// design action id -> the action name the renderer keydown switch handles
export const ACTION_OF = {
  play: 'playpause', home: 'home', select: 'tool-select', blade: 'split', snap: 'snap',
  marker: 'marker', duplicate: 'duplicate', del: 'delete', undo: 'undo', redo: 'redo',
};

// labels (Turkish for now; i18n later)
export const LABELS = {
  play: 'Oynat / Duraklat', home: 'Başa dön', select: 'Seçim aracı', blade: 'Oynatma çizgisinde böl',
  snap: 'Snap (mıknatıs)', marker: 'İşaretçi ekle', duplicate: 'Çoğalt', del: 'Sil', undo: 'Geri al', redo: 'Yinele',
  // 'blade' key now splits at the playhead (not a click-to-cut tool toggle)
};

let user = load();

function load() {
  try {
    const raw = (typeof localStorage !== 'undefined') && localStorage.getItem(LS_KEY);
    if (raw) { const o = JSON.parse(raw); if (o && typeof o === 'object') return o; }
  } catch (_) {}
  return {};
}
function save() { try { localStorage.setItem(LS_KEY, JSON.stringify(user)); } catch (_) {} }

export function getShortcuts() {
  const out = {};
  for (const id of ORDER) out[id] = user[id] || DEFAULTS[id];
  return out;
}
export function setCombo(id, combo) { if (combo) user[id] = combo; else delete user[id]; save(); }
export function resetCombo(id) { delete user[id]; save(); }
export function resetAll() { user = {}; save(); }

// keyboard event -> normalized combo string, or null for a pure modifier
export function eventToCombo(e) {
  const code = e.code || '';
  if (/^(Meta|Control|Shift|Alt)(Left|Right)?$/.test(code) || ['Meta', 'Control', 'Shift', 'Alt'].includes(e.key)) return null;
  const parts = [];
  if (e.metaKey || e.ctrlKey) parts.push('Mod');
  if (e.shiftKey) parts.push('Shift');
  if (e.altKey) parts.push('Alt');
  let k = code;
  if (code.startsWith('Key')) k = code.slice(3);
  else if (code.startsWith('Digit')) k = code.slice(5);
  else if (code === 'Backspace') k = 'Delete';
  else if (code === 'Space' || e.key === ' ') k = 'Space';
  else if (code === 'Escape') return null;
  else k = code;                       // Delete, Home, End, ArrowLeft, Enter, etc.
  parts.push(k);
  return parts.join('+');
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || '');
const PRETTY = {
  Mod: isMac ? '⌘' : 'Ctrl', Shift: '⇧', Alt: isMac ? '⌥' : 'Alt',
  Space: 'Space', Delete: '⌫', Home: 'Home', End: 'End', Enter: '↵',
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
};
export function comboTokens(combo) {
  if (!combo) return ['—'];
  return combo.split('+').map((p) => PRETTY[p] || p);
}

// resolve a keydown to one of the 10 actions (renderer action name) or null
export function resolveRemap(e) {
  const combo = eventToCombo(e);
  if (!combo) return null;
  const map = getShortcuts();
  for (const id of ORDER) if (map[id] === combo) return ACTION_OF[id];
  return null;
}
