// src/ui/mediabin.js
import { icon } from './icons.js';
import { t } from './i18n.js';

function mkEl(tag, cls, attrs) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (attrs) Object.assign(el, attrs);
  return el;
}

function fmtDur(sec) {
  if (!sec || sec <= 0) return '';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatKhz(sampleRate) {
  const k = sampleRate / 1000;
  return (Number.isInteger(k) ? k : k.toFixed(1)) + 'kHz';
}

export function createMediaBin(container, handlers = {}) {
  let items = [];
  let isCollapsed = false;
  let tab = 'media';      // 'media' (video/image/gif) | 'audio'
  let selectedId = null;  // for the Delete-key shortcut

  function remove(id) { if (handlers.onRemoveItem) handlers.onRemoveItem(id); }

  function buildItem(item) {
    const el = mkEl('div', 'mb-item');
    el.setAttribute('draggable', 'true');
    el.setAttribute('tabindex', '0');
    el.dataset.id = item.id;
    if (item.id === selectedId) el.classList.add('sel');

    // Thumbnail
    const thumb = mkEl('div', 'mb-thumb');
    if (item.type === 'audio') {
      thumb.classList.add('mb-thumb-audio');
      thumb.innerHTML = icon('music', 18);
    } else if (item.thumbnailPath) {
      const img = mkEl('img');
      img.src = 'file:///' + item.thumbnailPath.replace(/\\/g, '/');
      img.className = 'mb-thumb-img';
      img.draggable = false;
      img.style.webkitUserDrag = 'none';
      img.ondragstart = () => false;
      thumb.appendChild(img);
    } else if (item.type === 'image') {
      const img = mkEl('img');
      img.src = 'file:///' + item.sourcePath.replace(/\\/g, '/');
      img.className = 'mb-thumb-img';
      img.draggable = false;
      img.style.webkitUserDrag = 'none';
      img.ondragstart = () => false;
      thumb.appendChild(img);
    } else {
      thumb.classList.add('mb-thumb-empty');
      thumb.innerHTML = icon('video', 20);
    }

    if (item.type === 'video' && item.durationSec > 0) {
      const tdur = mkEl('span', 'mb-thumb-dur');
      tdur.textContent = fmtDur(item.durationSec);
      thumb.appendChild(tdur);
    }

    const info = mkEl('div', 'mb-info');
    const name = mkEl('div', 'mb-name');
    name.textContent = item.name || item.sourcePath.split(/[\\/]/).pop();
    info.appendChild(name);

    const meta = mkEl('div', 'mb-dur');
    const parts = [];
    if (item.type === 'audio') {
      if (item.sampleRate) parts.push(formatKhz(item.sampleRate));
      if (item.channels) parts.push(item.channels === 1 ? 'mono' : item.channels === 2 ? 'stereo' : item.channels + 'ch');
    } else if (item.width && item.height) {
      parts.push(item.width + '×' + item.height);
    }
    if (item.durationSec > 0) parts.push(fmtDur(item.durationSec));
    if (parts.length) { meta.textContent = parts.join(' · '); info.appendChild(meta); }

    el.appendChild(thumb);
    el.appendChild(info);

    // Delete button (hover / selected — semi-transparent, red on hover)
    const del = mkEl('button', 'mb-del', { title: t('Sil') });
    del.innerHTML = icon('trash', 13);
    del.draggable = false;
    del.addEventListener('mousedown', (e) => e.stopPropagation());
    del.addEventListener('dragstart', (e) => { e.preventDefault(); e.stopPropagation(); });
    del.addEventListener('click', (e) => { e.stopPropagation(); remove(item.id); });
    el.appendChild(del);

    el.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('application/x-samet-media', item.id);
      e.dataTransfer.setData('text/plain', item.id);
      e.dataTransfer.effectAllowed = 'copyMove';
    });
    el.addEventListener('dblclick', () => { if (handlers.onItemActivate) handlers.onItemActivate(item.id); });
    el.addEventListener('click', () => {
      selectedId = item.id;
      container.querySelectorAll('.mb-item').forEach((x) => x.classList.toggle('sel', x === el));
    });
    // Delete-key removes the focused item. stopPropagation keeps it from also
    // triggering the timeline clip-delete shortcut.
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        remove(item.id);
      }
    });
    return el;
  }

  function render(newItems) {
    items = newItems || items;
    container.innerHTML = '';

    if (isCollapsed) {
      container.classList.add('collapsed');
      const expandBtn = mkEl('button', 'mb-expand-btn', { title: t('Medya panelini aç') });
      expandBtn.innerHTML = icon('chevronRight', 15);
      expandBtn.addEventListener('click', () => { isCollapsed = false; render(); });
      container.appendChild(expandBtn);
      const vlabel = mkEl('div', 'rail-label');
      vlabel.textContent = t('Medya');
      container.appendChild(vlabel);
      return;
    }

    container.classList.remove('collapsed');

    // Header: Medya / Ses tabs + count + collapse
    const header = mkEl('div', 'mb-header');
    const tabs = mkEl('div', 'mb-tabs');
    const mediaTab = mkEl('button', 'mb-tab' + (tab === 'media' ? ' on' : ''), { textContent: t('Medya') });
    const audioTab = mkEl('button', 'mb-tab' + (tab === 'audio' ? ' on' : ''), { textContent: t('Ses') });
    mediaTab.addEventListener('click', () => { tab = 'media'; render(); });
    audioTab.addEventListener('click', () => { tab = 'audio'; render(); });
    tabs.appendChild(mediaTab);
    tabs.appendChild(audioTab);
    const right = mkEl('div', 'mb-head-r');
    const count = mkEl('span', 'mb-count'); count.textContent = String(items.length);
    const collapseBtn = mkEl('button', 'mb-collapse-btn', { title: t('Daralt') });
    collapseBtn.innerHTML = icon('chevronLeft', 15);
    collapseBtn.addEventListener('click', () => { isCollapsed = true; render(); });
    right.appendChild(count);
    right.appendChild(collapseBtn);
    header.appendChild(tabs);
    header.appendChild(right);
    container.appendChild(header);

    const importBtn = mkEl('button', 'mb-import-btn');
    importBtn.innerHTML = icon('plus', 15) + ' ' + t('Dosya ekle');
    importBtn.addEventListener('click', () => { if (handlers.onImport) handlers.onImport(); });
    container.appendChild(importBtn);

    const list = mkEl('div', 'mb-list');
    const shown = items.filter((it) => (tab === 'audio' ? it.type === 'audio' : it.type !== 'audio'));
    if (shown.length === 0) {
      const hint = mkEl('div', 'mb-empty');
      hint.textContent = tab === 'audio' ? t('Ses dosyası yok.') : t('Henüz medya yok.');
      list.appendChild(hint);
    } else {
      shown.forEach((item) => list.appendChild(buildItem(item)));
    }
    container.appendChild(list);
  }

  render([]);

  return {
    render,
    get collapsed() { return isCollapsed; }
  };
}
