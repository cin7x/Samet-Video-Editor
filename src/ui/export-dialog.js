import { availableResolutions } from './resolutions.js';
import { t } from './i18n.js';

export function createExportDialog(handlers) {
  // handlers: { onExport({kind,height,fps,codec,audioFormat,quality}), onCancel() }
  function open(sourceHeight, sourceFps, hasSelection, nativeHeight) {
    const res = availableResolutions(sourceHeight); // [{label,height,locked}]
    const origFpsLabel = sourceFps ? `${t('Orijinal')} · ${sourceFps}` : t('Orijinal');
    // Safer default: a 120fps source at "Orijinal" is ~4x the encode work + file size of
    // 60. Default to 60 for high-fps sources (orig still selectable → real 120); never
    // upscale a ≤60fps source (default to orig so 30fps stays 30, not frame-doubled to 60).
    const defFps = (sourceFps && sourceFps > 60) ? '60' : 'orig';
    const back = document.createElement('div');
    back.className = 'modal-back';

    // Flag resolutions taller than the source as "upscale" (↑): still selectable, but the
    // user is warned they only inflate the file with no added detail. Default stays "copy"
    // (lossless, smallest) so upscaling is never the silent default.
    const resBtns = res.map((r) => {
      const up = !!nativeHeight && !r.locked && r.height > nativeHeight;
      return `<button class="seg-btn${r.locked ? ' locked' : ''}${up ? ' upscale' : ''}" data-group="mp4res" data-val="${r.height}"`
        + ` ${r.locked ? 'disabled' : ''}${up ? ` title="${t('Kaynaktan büyük — dosya şişer, detay artmaz')}"` : ''}>${r.label}${up ? ' ↑' : ''}</button>`;
    }).join('');

    const scopeRow = hasSelection ? `
          <div class="label">${t('Kapsam')}</div>
          <div class="seg" data-group="scope">
            <button class="seg-btn active" data-val="all">${t('Tüm proje')}</button>
            <button class="seg-btn" data-val="selection">${t('Seçili klip')}</button>
          </div>` : '';

    back.innerHTML = `
      <div class="modal">
        <div class="modal-head"><h3>${t('Videoyu dışa aktar')}</h3><button id="x" class="icon-btn" title="${t('Kapat')}">✕</button></div>

        <div id="form">
          ${scopeRow}
          <div class="label">${t('Format')}</div>
          <div class="seg" data-group="format">
            <button class="seg-btn active" data-val="mp4">${t('MP4 video')}</button>
            <button class="seg-btn" data-val="gif">GIF</button>
            <button class="seg-btn" data-val="audio">${t('Ses')}</button>
          </div>

          <div data-panel="mp4">
            <div class="label">${t('Çözünürlük')}</div>
            <div class="seg wrap" data-group="mp4res">
              <button class="seg-btn active" data-val="copy">${t('Orijinal (kopya)')}</button>
              ${resBtns}
            </div>
            <div data-when="encode">
              <div class="label">${t('Kare hızı (FPS)')}</div>
              <div class="seg" data-group="fps">
                <button class="seg-btn${defFps === 'orig' ? ' active' : ''}" data-val="orig">${origFpsLabel}</button>
                <button class="seg-btn${defFps === '60' ? ' active' : ''}" data-val="60">60</button>
                <button class="seg-btn" data-val="30">30</button>
              </div>
              <div class="label">${t('Kodek')}</div>
              <div class="seg" data-group="codec">
                <button class="seg-btn active" data-val="h264">${t('H.264 (uyumlu)')}</button>
                <button class="seg-btn" data-val="av1">${t('AV1 (küçük)')}</button>
              </div>
              <div class="label">${t('Kalite')}</div>
              <div class="seg" data-group="quality">
                <button class="seg-btn" data-val="high">${t('Yüksek')}</button>
                <button class="seg-btn active" data-val="balanced">${t('Dengeli')}</button>
                <button class="seg-btn" data-val="small">${t('Küçük')}</button>
              </div>
            </div>
            <div class="muted exp-note" data-note="copy" style="font-size:11px">${t('Yeniden kodlamasız kopya — en hızlı, ama en büyük dosya (kaynak bitrate korunur).')}</div>
            <div class="muted exp-note" data-note="av1" style="font-size:11px;display:none">${t('AV1: ~%30 küçük, modern cihaz/tarayıcı için (çok eski cihazlar oynatamayabilir).')}</div>
          </div>

          <div data-panel="gif" style="display:none">
            <div class="label">${t('Çözünürlük')}</div>
            <div class="seg" data-group="gifres">
              <button class="seg-btn active" data-val="480">480p</button>
              <button class="seg-btn" data-val="360">360p</button>
              <button class="seg-btn" data-val="240">240p</button>
            </div>
            <div class="label">${t('Kare hızı (FPS)')}</div>
            <div class="seg" data-group="giffps">
              <button class="seg-btn" data-val="24">24</button>
              <button class="seg-btn active" data-val="15">15</button>
              <button class="seg-btn" data-val="10">10</button>
            </div>
            <div class="label">${t('Kalite')}</div>
            <div class="seg" data-group="gifquality">
              <button class="seg-btn" data-val="high">${t('Yüksek')}</button>
              <button class="seg-btn active" data-val="balanced">${t('Dengeli')}</button>
              <button class="seg-btn" data-val="small">${t('Küçük')}</button>
            </div>
          </div>

          <div data-panel="audio" style="display:none">
            <div class="label">${t('Ses formatı')}</div>
            <div class="seg" data-group="audiofmt">
              <button class="seg-btn active" data-val="mp3">MP3</button>
              <button class="seg-btn" data-val="wav">WAV</button>
            </div>
          </div>

          <button id="do-export" class="btn primary" style="width:100%;justify-content:center;margin-top:14px">${t('Dışa aktar')}</button>
        </div>

        <div id="prog" class="hidden">
          <div class="bar"><div id="fill"></div></div><span id="pct">0%</span>
          <button id="cancel" class="btn small">${t('İptal')}</button>
        </div>
      </div>`;
    document.body.appendChild(back);

    const sel = { format: 'mp4', mp4res: 'copy', fps: defFps, codec: 'h264', quality: 'balanced', gifres: '480', giffps: '15', gifquality: 'balanced', audiofmt: 'mp3', scope: 'all' };

    function syncVisibility() {
      back.querySelectorAll('[data-panel]').forEach((p) => { p.style.display = p.dataset.panel === sel.format ? '' : 'none'; });
      const isCopy = sel.mp4res === 'copy';
      const enc = back.querySelector('[data-when="encode"]');
      if (enc) enc.style.display = isCopy ? 'none' : '';
      const nc = back.querySelector('.exp-note[data-note="copy"]');
      if (nc) nc.style.display = isCopy ? '' : 'none';
      const na = back.querySelector('.exp-note[data-note="av1"]');
      if (na) na.style.display = (!isCopy && sel.codec === 'av1') ? '' : 'none';
    }

    // Generic segmented-control handler
    back.querySelectorAll('.seg-btn').forEach((b) => {
      if (b.classList.contains('locked')) return;
      b.onclick = () => {
        const seg = b.closest('.seg');
        sel[seg.dataset.group] = b.dataset.val;
        seg.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
        syncVisibility();
      };
    });
    syncVisibility();

    back.querySelector('#do-export').onclick = () => {
      let target;
      if (sel.format === 'gif') {
        target = { kind: 'gif', height: Number(sel.gifres), fps: Number(sel.giffps), quality: sel.gifquality };
      } else if (sel.format === 'audio') {
        target = { kind: 'audio', audioFormat: sel.audiofmt, height: null };
      } else if (sel.mp4res === 'copy') {
        // Stream copy when every cut lands on a source keyframe; otherwise the export
        // falls back to a re-encode, and `lossless` keeps that fallback visually identical
        // to the source instead of dropping to the balanced default.
        target = { kind: 'mp4', height: null, codec: 'h264', quality: 'lossless' };
      } else {
        target = { kind: 'mp4', height: Number(sel.mp4res), codec: sel.codec, quality: sel.quality };
        if (sel.fps !== 'orig') target.fps = Number(sel.fps);        // numeric fps forces re-encode at that rate
      }
      target.scope = sel.scope;   // 'all' | 'selection' → renderer maps to an export range
      // The renderer chooses the output path next, then calls begin(info) to switch
      // this dialog into the progress card. (If the user cancels the save dialog, the
      // form stays — no UI switch here.)
      handlers.onExport(target);
    };

    back.querySelector('#x').onclick = () => back.remove();

    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const fmtDur = (s) => { s = Math.max(0, Math.round(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    const fmtSize = (b) => { if (!b) return '—'; const mb = b / 1048576; return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`; };
    const fmtEta = (s) => {
      if (!isFinite(s) || s <= 0) return '…';
      s = Math.round(s);
      if (s < 60) return `~${s} sn`;
      const m = Math.floor(s / 60), ss = s % 60;
      return ss ? `~${m} dk ${ss} sn` : `~${m} dk`;
    };

    // begin(info): switch the dialog into the progress card (the
    // twin of the done receipt #4). info: { file, codec, width, height }.
    let progStart = 0;
    function begin(info) {
      info = info || {};
      progStart = Date.now();
      const res = (info.width && info.height) ? `${info.width}×${info.height}` : '—';
      const m = back.querySelector('.modal');
      m.classList.add('exp-progress', 'play');
      m.innerHTML = `
        <div class="exp-top">
          <span class="exp-spin"><svg viewBox="0 0 24 24"><circle class="exp-tr" cx="12" cy="12" r="9"/><circle class="exp-pg" cx="12" cy="12" r="9"/></svg></span>
          <div><h3>${t('Dışa aktarılıyor')}</h3><div class="exp-sub">${t('İşleniyor…')}</div></div>
        </div>
        <div class="exp-rows">
          <div class="exp-row"><span class="exp-k">${t('Dosya')}</span><span class="exp-v">${esc(info.file)}</span></div>
          <div class="exp-row"><span class="exp-k">${t('Codec')}</span><span class="exp-v">${esc(info.codec) || '—'}</span></div>
          <div class="exp-row"><span class="exp-k">${t('Çözünürlük')}</span><span class="exp-v">${res}</span></div>
          <div class="exp-row"><span class="exp-k">${t('Kalan')}</span><span class="exp-v" id="exp-eta">…</span></div>
        </div>
        <div class="exp-barrow">
          <div class="exp-track"><div class="exp-fill" id="exp-fill"></div></div>
          <div class="exp-meta"><span>${t('İşleniyor')}</span><span id="exp-pct" class="mono">%0</span></div>
        </div>
        <div class="exp-acts"><button id="cancel" class="btn">${t('İptal')}</button></div>`;
      m.querySelector('#cancel').onclick = () => { handlers.onCancel(); back.remove(); };
      const trk = m.querySelector('.exp-track'); if (trk) trk.classList.add('exp-prep');   // indeterminate until 1st tick
    }

    function setProgress(p) {
      const f = back.querySelector('#exp-fill'); const pc = back.querySelector('#exp-pct'); const eta = back.querySelector('#exp-eta');
      const pct = Math.max(0, Math.min(100, Math.round(p)));
      const trk = back.querySelector('.exp-track'); if (trk && pct > 0) trk.classList.remove('exp-prep');  // real progress → determinate
      if (f) f.style.width = pct + '%';
      if (pc) pc.textContent = '%' + pct;
      if (eta && progStart && pct > 1 && pct < 100) {
        const elapsed = (Date.now() - progStart) / 1000;
        eta.textContent = fmtEta(elapsed * (100 - pct) / pct);
      } else if (eta && pct >= 100) {
        eta.textContent = '~0 sn';
      }
    }

    // done(result): { ok, error?, summary?{ file, path, codec, durationSec, width, height, sizeBytes } }
    // Success → "Özet / Fiş" receipt card. Error → simple message.
    function done(result) {
      const m = back.querySelector('.modal');
      if (!m) return;                          // dialog already closed (e.g. cancelled)
      m.classList.remove('exp-progress');      // morph progress → done
      if (!result || !result.ok) {
        m.innerHTML =
          `<div class="modal-head"><h3>${t('Videoyu dışa aktar')}</h3><button id="x" class="icon-btn" title="${t('Kapat')}">✕</button></div>
           <div class="exp-err"><p>${t('✗ Hata: ')}${esc(result && result.error)}</p>
             <div class="exp-done-row"><button id="ok" class="btn small">${t('Tamam')}</button></div></div>`;
        m.querySelector('#x').onclick = () => back.remove();
        m.querySelector('#ok').onclick = () => back.remove();
        return;
      }
      const s = result.summary || {};
      const res = (s.width && s.height) ? `${s.width}×${s.height}` : '—';
      m.classList.remove('play'); void m.offsetWidth; m.classList.add('exp-receipt', 'play');  // restart entry anim (spinner→tick)
      m.innerHTML = `
        <div class="exp-top">
          <span class="exp-seal"><svg viewBox="0 0 24 24"><path class="exp-ck" pathLength="1" d="M5 12.5 10 17 19 7"/></svg></span>
          <div><h3>${t('Dışa aktarıldı')}</h3><div class="exp-sub">${t('Özet')}</div></div>
        </div>
        <div class="exp-rows">
          <div class="exp-row"><span class="exp-k">${t('Dosya')}</span><span class="exp-v">${esc(s.file)}</span></div>
          <div class="exp-row"><span class="exp-k">${t('Codec')}</span><span class="exp-v">${esc(s.codec) || '—'}</span></div>
          <div class="exp-row"><span class="exp-k">${t('Süre')}</span><span class="exp-v">${fmtDur(s.durationSec)}</span></div>
          <div class="exp-row"><span class="exp-k">${t('Çözünürlük')}</span><span class="exp-v">${res}</span></div>
          <div class="exp-row"><span class="exp-k">${t('Boyut')}</span><span class="exp-v">${fmtSize(s.sizeBytes)}</span></div>
          <div class="exp-row"><span class="exp-k">${t('İşlem süresi')}</span><span class="exp-v">${s.elapsedMs ? (s.elapsedMs / 1000).toFixed(1) + ' sn' : '—'}</span></div>
        </div>
        <div class="exp-acts">
          <button id="reveal" class="btn">${t('Klasörde göster')}</button>
          <button id="ok" class="btn primary">${t('Tamam')}</button>
        </div>`;
      m.querySelector('#ok').onclick = () => back.remove();
      const rb = m.querySelector('#reveal');
      if (rb) rb.onclick = () => { if (handlers.onReveal && s.path) handlers.onReveal(s.path); };
    }
    return { begin, setProgress, done };
  }
  return { open };
}
