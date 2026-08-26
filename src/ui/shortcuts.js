// Map a KeyboardEvent-like object to an action name (or null). Pure/testable.
// matchShortcut handles the FIXED shortcuts. The 10 remappable editor actions
// (play/home/select/blade/snap/marker/duplicate/del/undo/redo) are resolved
// FIRST by shortcut-map.resolveRemap in the renderer, so they're not here.
export function matchShortcut(e) {
  const ctrl = e.ctrlKey || e.metaKey;
  const k = e.key;
  const low = typeof k === 'string' ? k.toLowerCase() : k;
  if (ctrl && low === 'y') return 'redo';           // convenience alias (primary undo/redo are remappable)
  if (ctrl && low === 's') return 'save';
  if (ctrl && low === 'o') return 'open';
  if (ctrl && low === 'c') return 'copy';
  if (ctrl && low === 'v') return 'paste';
  if (ctrl) return null;                            // other ctrl combos (incl. remappable Mod+Z/Mod+D) → remap layer
  if (k === 'ArrowLeft') return 'frame-back';
  if (k === 'ArrowRight') return 'frame-fwd';
  if (e.shiftKey && low === 's') return 'detach';   // Shift+S = ses ayır
  if (e.shiftKey && low === 'z') return 'zoom-fit';  // Shift+Z = tüm zaman çizelgesini sığdır
  if (low === 'z') return 'zoom-selection';         // Z = seçime yakınlaş
  if (low === 'c') return 'tool-blade';             // C = bıçak aracı (tıkla-kes). B = çizgide böl (remap layer)
  if (low === 'i') return 'set-in';
  if (low === 'o') return 'set-out';
  if (k === 'End') return 'end';
  if (k === 'Escape') return 'deselect';
  if (k === '+' || k === '=') return 'zoom-in';
  if (k === '-' || k === '_') return 'zoom-out';
  return null;
}

// Should shortcuts be ignored because the user is typing in a field?
export function isEditableTarget(el) {
  if (!el) return false;
  const tag = (el.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || el.isContentEditable === true;
}
