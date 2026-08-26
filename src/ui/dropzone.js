import { icon } from './icons.js';
import { t } from './i18n.js';

export function createDropzone(onPick) {
  const el = document.createElement('div');
  el.className = 'dropzone';
  el.innerHTML = `
    <div class="dz-inner">
      <div class="dz-icon">${icon('import', 26)}</div>
      <div class="dz-title">${t('Videoyu buraya sürükle')}</div>
      <div class="dz-sub">${t('içe aktar, sonra Medya\'dan timeline\'a sürükle')}</div>
      <button class="dz-btn">${t('Dosya Seç')}</button>
    </div>`;
  el.querySelector('.dz-btn').addEventListener('click', (e) => { e.stopPropagation(); onPick(); });
  el.addEventListener('click', () => onPick());
  el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', () => el.classList.remove('over')); // body drop handler performs the import
  return el;
}
