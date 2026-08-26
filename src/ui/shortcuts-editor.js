// shortcuts-editor.js — modal to rebind the 10 editor shortcuts.
import { icon } from './icons.js';
import { ORDER, DEFAULTS, LABELS, getShortcuts, setCombo, resetCombo, resetAll, eventToCombo, comboTokens } from './shortcut-map.js';
import { t } from './i18n.js';

export function createShortcutsEditor() {
  let back = null;
  let listening = null;        // action id capturing a key
  let keyHandler = null;

  function stopListening() {
    listening = null;
    window.__sametCapturingKey = false;
    if (keyHandler) { window.removeEventListener('keydown', keyHandler, true); keyHandler = null; }
  }

  function startListening(id) {
    stopListening();
    listening = id;
    window.__sametCapturingKey = true;
    keyHandler = (e) => {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') { stopListening(); renderRows(); return; }
      const combo = eventToCombo(e);
      if (!combo) return;                       // pure modifier — keep waiting
      setCombo(id, combo);
      stopListening();
      renderRows();
    };
    window.addEventListener('keydown', keyHandler, true);
    renderRows();
  }

  function renderRows() {
    if (!back) return;
    const list = back.querySelector('.sc-list');
    const map = getShortcuts();
    const counts = {};
    ORDER.forEach((id) => { counts[map[id]] = (counts[map[id]] || 0) + 1; });

    list.innerHTML = ORDER.map((id) => {
      const combo = map[id];
      const isListening = listening === id;
      const dupe = counts[combo] > 1;
      const changed = combo !== DEFAULTS[id];
      const keys = isListening
        ? `<span class="sc-listening">${t('Bir tuşa bas…')}</span>`
        : comboTokens(combo).map((t) => `<kbd>${t}</kbd>`).join('');
      return `<div class="sc-row ${isListening ? 'listening' : ''}" data-id="${id}">
        <span class="sc-name">${t(LABELS[id])}</span>
        ${changed && !isListening ? `<button class="sc-undo" data-reset="${id}" title="${t('Varsayılana')}">${icon('reset', 13)}</button>` : ''}
        <button class="sc-keys ${dupe ? 'dupe' : ''}" data-capture="${id}">${keys}</button>
      </div>`;
    }).join('');

    list.querySelectorAll('[data-capture]').forEach((b) => {
      b.onclick = () => { const id = b.dataset.capture; startListening(listening === id ? null : id); };
    });
    list.querySelectorAll('[data-reset]').forEach((b) => {
      b.onclick = (e) => { e.stopPropagation(); resetCombo(b.dataset.reset); renderRows(); };
    });
  }

  function close() {
    stopListening();
    if (back) { back.remove(); back = null; }
  }

  function open() {
    close();
    back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `
      <div class="modal sc-modal">
        <div class="modal-head">
          <h3>${icon('keyboard', 18)} ${t('Kısayollar')}</h3>
          <button class="icon-btn" id="sc-x" title="${t('Kapat')}">${icon('close', 16)}</button>
        </div>
        <div class="sc-hint">${t('Değiştirmek için bir eyleme, sonra yeni tuş kombinasyonuna bas. Çakışmalar kırmızı çerçeveyle gösterilir.')}</div>
        <div class="sc-list"></div>
        <div class="sc-foot">
          <button class="btn ghost" id="sc-reset">${icon('reset', 15)} ${t('Varsayılana sıfırla')}</button>
          <button class="btn primary" id="sc-close">${t('Kapat')}</button>
        </div>
      </div>`;
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(); });
    document.body.appendChild(back);
    back.querySelector('#sc-x').onclick = close;
    back.querySelector('#sc-close').onclick = close;
    back.querySelector('#sc-reset').onclick = () => { resetAll(); renderRows(); };
    renderRows();
  }

  return { open, close };
}
