// src/ui/context-menu.js — lightweight right-click menu. One instance, one menu
// open at a time. Closes on outside-click / scroll / resize / blur / Escape.
//
// open(x, y, items) where items is an array of:
//   { label, icon, hint, danger, disabled, onClick }   — an action row
//   { separator: true }                                 — a divider

export function createContextMenu() {
  let el = null;

  function close() {
    if (!el) return;
    el.remove();
    el = null;
    window.removeEventListener('mousedown', onDocDown, true);
    window.removeEventListener('scroll', close, true);
    window.removeEventListener('resize', close);
    window.removeEventListener('blur', close);
    window.removeEventListener('keydown', onKey, true);
  }

  function onDocDown(e) { if (el && !el.contains(e.target)) close(); }
  function onKey(e) { if (e.key === 'Escape') { e.preventDefault(); close(); } }

  function open(x, y, items) {
    close();
    el = document.createElement('div');
    el.className = 'ctx-menu';
    for (const it of items) {
      if (it.separator) {
        const sep = document.createElement('div');
        sep.className = 'ctx-sep';
        el.appendChild(sep);
        continue;
      }
      const b = document.createElement('button');
      b.className = 'ctx-item' + (it.danger ? ' danger' : '');
      b.disabled = !!it.disabled;
      b.innerHTML =
        `<span class="ctx-ico">${it.icon || ''}</span>` +
        `<span class="ctx-label">${it.label}</span>` +
        (it.hint ? `<kbd class="ctx-hint">${it.hint}</kbd>` : '');
      if (!it.disabled) {
        b.addEventListener('click', () => { close(); it.onClick && it.onClick(); });
      }
      el.appendChild(b);
    }
    document.body.appendChild(el);

    // Position + clamp to viewport so it never spills off-screen.
    const r = el.getBoundingClientRect();
    const px = Math.min(x, window.innerWidth - r.width - 8);
    const py = Math.min(y, window.innerHeight - r.height - 8);
    el.style.left = Math.max(8, px) + 'px';
    el.style.top = Math.max(8, py) + 'px';

    window.addEventListener('mousedown', onDocDown, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', onKey, true);
  }

  return { open, close };
}
