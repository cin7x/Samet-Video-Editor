import { t } from './i18n.js';

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * confirmModal — an in-app styled replacement for native confirm()/messageBox.
 * opts: {
 *   title, message,
 *   tone: 'info' | 'warn',                       // header accent + icon
 *   buttons: [{ label, value, kind }]            // kind: 'primary' | 'danger' | '' (ghost)
 * }
 * Returns a Promise resolving to the chosen button's `value`. ESC / backdrop click
 * resolve the button whose value is null (the cancel), or null if none.
 */
export function confirmModal({ title, message, tone = 'info', buttons = [{ label: t('Tamam'), value: true, kind: 'primary' }] }) {
  return new Promise((resolve) => {
    const cancelValue = (() => { const b = buttons.find((x) => x.value === null); return b ? b.value : null; })();

    const back = document.createElement('div');
    back.className = 'modal-back';
    const ICON = tone === 'warn'
      ? `<svg viewBox="0 0 24 24" class="mc-ic-svg"><path d="M12 3 22 20H2L12 3Z"/><path d="M12 10v5" class="mc-ic-mark"/><circle cx="12" cy="17.5" r="0.4" class="mc-ic-mark"/></svg>`
      : `<svg viewBox="0 0 24 24" class="mc-ic-svg"><circle cx="12" cy="12" r="9"/><path d="M12 11v6" class="mc-ic-mark"/><circle cx="12" cy="7.5" r="0.4" class="mc-ic-mark"/></svg>`;
    const btnHtml = buttons
      .map((b, i) => `<button data-i="${i}" class="btn ${b.kind || ''}">${esc(b.label)}</button>`)
      .join('');
    back.innerHTML = `
      <div class="modal modal-confirm mc-${tone}">
        <div class="mc-head"><span class="mc-ic">${ICON}</span><h3>${esc(title)}</h3></div>
        <p class="mc-msg">${esc(message)}</p>
        <div class="mc-acts">${btnHtml}</div>
      </div>`;
    document.body.appendChild(back);

    function done(v) {
      back.remove();
      document.removeEventListener('keydown', onKey, true);
      resolve(v);
    }
    back.querySelectorAll('.mc-acts button').forEach((el) => {
      el.onclick = () => done(buttons[+el.dataset.i].value);
    });
    back.addEventListener('mousedown', (e) => { if (e.target === back) done(cancelValue); });
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); done(cancelValue); }
      else if (e.key === 'Enter') { const p = buttons.find((b) => b.kind === 'primary'); if (p) { e.preventDefault(); done(p.value); } }
    }
    document.addEventListener('keydown', onKey, true);

    const pf = back.querySelector('.btn.primary') || back.querySelector('.mc-acts button:last-child');
    if (pf) pf.focus();
  });
}
