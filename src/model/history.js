// Immutable undo/redo stack over Project snapshots.
export function createHistory(initial) { return { past: [], present: initial, future: [] }; }
export function push(history, next) {
  return { past: [...history.past, history.present], present: next, future: [] };
}
export function undo(history) {
  if (!history.past.length) return history;
  const prev = history.past[history.past.length - 1];
  return { past: history.past.slice(0, -1), present: prev, future: [history.present, ...history.future] };
}
export function redo(history) {
  if (!history.future.length) return history;
  const next = history.future[0];
  return { past: [...history.past, history.present], present: next, future: history.future.slice(1) };
}
export function canUndo(history) { return history.past.length > 0; }
export function canRedo(history) { return history.future.length > 0; }
