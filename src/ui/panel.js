import { icon } from './icons.js';
import { cssColorFilter } from '../model/color.js';
import { THEMES } from '../model/themes.js';
import { FONTS } from '../model/fonts.js';
import { t, getLang } from './i18n.js';

const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Color-grade presets: one-click montage looks on the existing {brightness, contrast,
// saturation, temp} model (preview cssColorFilter + export eq both honor these fields).
const COLOR_PRESETS = {
  reset:     { brightness: 100, contrast: 100, saturation: 100, temp: 0 },
  vivid:     { brightness: 104, contrast: 114, saturation: 140, temp: 5 },
  cinematic: { brightness: 98,  contrast: 122, saturation: 88,  temp: -18 },
  warm:      { brightness: 103, contrast: 106, saturation: 112, temp: 45 },
  cold:      { brightness: 100, contrast: 106, saturation: 96,  temp: -45 },
  vintage:   { brightness: 96,  contrast: 88,  saturation: 72,  temp: 35 },
  punch:     { brightness: 100, contrast: 140, saturation: 128, temp: 0 },
};

// ── Audio-fade visual (Ses tab) — a waveform with the gain ENVELOPE drawn on top:
// it rises over the fade-in seconds, holds flat, then falls over the fade-out seconds,
// scaled to the clip's duration. Live-updates as the sliders move.
const FADE_BARS = (() => {
  let s = '';
  for (let i = 0; i < 40; i++) {
    const h = 14 + 70 * Math.abs(Math.sin(i * 1.7) * 0.7 + Math.sin(i * 0.5) * 0.3);
    s += `<rect x="${(i * 2.5 + 0.4).toFixed(2)}" y="${((100 - h) / 2).toFixed(2)}" width="1.5" height="${h.toFixed(2)}" rx="0.7"/>`;
  }
  return s;
})();
function fadeEnvPoints(fi, fo, dur) {
  const d = dur > 0 ? dur : 1;
  let inX = Math.max(0, Math.min(1, fi / d));
  let outX = 1 - Math.max(0, Math.min(1, fo / d));
  if (inX > outX) { const m = (inX + outX) / 2; inX = m; outX = m; }   // overlapping fades meet
  return `0,100 ${(inX * 100).toFixed(1)},6 ${(outX * 100).toFixed(1)},6 100,100`;
}
function fadeWaveSvg(fi, fo, dur) {
  const env = fadeEnvPoints(fi, fo, dur);
  return `<svg class="pp-fade-wave" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
    <g class="ffw-bars">${FADE_BARS}</g>
    <polygon class="ffw-env" points="${env}"></polygon>
    <polyline class="ffw-line" points="${env}"></polyline>
  </svg>`;
}

export function createPanel(container, handlers) {
  // handlers: { onColorLive(patch), onColorCommit(patch),
  //             onVolumeLive(v), onVolumeCommit(v), onSpeedLive(s), onSpeedCommit(s),
  //             onMute(), onRestoreAudio(), onFit(mode), onTransformReset(),
  //             onSplit(), onDuplicate(), onDelete(), onFreeze(), onDetachAudio(),
  //             onToggleCollapse(collapsed), onTheme(accent), onOpenShortcuts() }
  let collapsed = false;
  let tab = 'transform';            // properties sub-tab
  let selMeta = { count: 0 };       // multi-select info from the renderer
  let view = 'properties';          // 'properties' | 'settings'
  let lastClipId = null;            // preserve panel scroll across same-clip re-renders
  let accent = THEMES[0].accent;    // current theme accent (for swatch highlight)
  const SPEEDS = [0.5, 1, 1.5, 2];

  function setAccent(a) { accent = a; }

  function clipFrameBg(clip) {
    const p = clip.thumbnailPath || (clip.filmstrip && clip.filmstrip[0]);
    if (p) return `center/cover no-repeat url(file:///${String(p).replace(/\\/g, '/')})`;
    return 'linear-gradient(135deg, var(--bg-2), var(--bg-3))';
  }

  // ---------- Settings view ----------
  function settingsHtml() {
    const swatches = THEMES.map((th) => {
      const on = th.accent === accent;
      return `<button class="themesw ${on ? 'on' : ''}" data-accent="${th.accent}" title="${t(th.label)}" style="--sw:${th.accent}"><span class="themesw-c">${on ? icon('check', 15) : ''}</span></button>`;
    }).join('');
    const sel = THEMES.find((th) => th.accent === accent) || THEMES[0];
    const lang = getLang();
    return `
      <div class="panel-body">
        <div class="psec">
          <span class="label">${icon('globe', 13)} ${t('Dil')}</span>
          <div class="lang-seg">
            <button class="${lang === 'tr' ? 'on' : ''}" data-lang="tr">Türkçe</button>
            <button class="${lang === 'en' ? 'on' : ''}" data-lang="en">English</button>
          </div>
        </div>
        <div class="psec">
          <span class="label">${t('Editör teması')}</span>
          <div class="themerow">${swatches}</div>
          <div class="themename">${t(sel.label)}${sel.dflt ? `<span class="themename-tag"> · ${t('varsayılan')}</span>` : ''}</div>
        </div>
        <div class="psec">
          <span class="label">${t('Kısayollar')}</span>
          <button class="chipbtn wide" id="open-shortcuts">${icon('keyboard', 15)}<span style="flex:1;text-align:left">${t('Kısayolları düzenle')}</span>${icon('chevronRight', 15)}</button>
        </div>
      </div>`;
  }

  // ---------- Properties view ----------
  function textPropsHtml(clip) {
    const fontOpts = Object.entries(FONTS).map(([k, f]) => `<option value="${k}" ${clip.font === k ? 'selected' : ''}>${f.label}</option>`).join('');
    const sizePct = Math.round((clip.fontFrac || 0.1) * 100);
    const owVal = clip.outlineWidth != null ? clip.outlineWidth : 0.05;
    const owPct = Math.round(owVal * 100);
    return `
      <div class="panel-body pp-e">
        <div class="panel-clipname"><span class="dot"></span>${icon('split', 14)}
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${t('Yazı')}</span></div>
        <div class="pp-tabcontent">
          <div class="psec">
            <span class="label">${t('Metin')}</span>
            <textarea id="txt-content" class="txt-area" rows="2" spellcheck="false">${escHtml(clip.text || '')}</textarea>
          </div>
          <div class="psec">
            <span class="label">${t('Yazı tipi')}</span>
            <select id="txt-font" class="txt-select">${fontOpts}</select>
            <button id="txt-bold" class="speedpill ${clip.bold ? 'on' : ''}" style="margin-top:8px">${t('Kalın')}</button>
          </div>
          <div class="psec">
            <span class="label">${t('Boyut')}</span>
            <div class="prow"><input class="slider" id="txt-size" type="range" min="3" max="30" value="${sizePct}">
              <span class="preadout mono" id="txt-size-out">${sizePct}%</span></div>
          </div>
          <div class="psec">
            <span class="label">${t('Renk')}</span>
            <input type="color" id="txt-color" class="txt-color" value="${clip.color || '#ffffff'}">
          </div>
          <div class="psec">
            <span class="label">${t('Kenarlık')}</span>
            <button id="txt-outline" class="speedpill ${clip.outline ? 'on' : ''}">${t('Kenarlık')}</button>
            <input type="color" id="txt-outline-color" class="txt-color" style="margin-top:8px${clip.outline ? '' : ';opacity:.4;pointer-events:none'}" value="${clip.outlineColor || '#000000'}">
            <div class="prow" style="margin-top:8px${clip.outline ? '' : ';opacity:.4;pointer-events:none'}" id="txt-outline-wrow">
              <input class="slider" id="txt-outline-width" type="range" min="0" max="0.20" step="0.01" value="${owVal}">
              <span class="preadout mono" id="txt-outline-width-out">${owPct}%</span>
            </div>
          </div>
        </div>
      </div>
      <div class="pp-actionbar">
        <button class="ico" id="duplicate" title="${t('Çoğalt (Ctrl+D)')}">${icon('duplicate', 16)}</button>
        <button class="ico danger" id="del" title="${t('Sil (Del)')}">${icon('trash', 16)}</button>
      </div>`;
  }

  function propsHtml(clip) {
    if (!clip) return `<div class="panel-empty">${icon('cursor', 30)}<p>${t("Düzenlemek için timeline'dan bir klip seçin.")}</p></div>`;
    if (clip.type === 'text' && (!selMeta || selMeta.count <= 1)) return textPropsHtml(clip);

    const isAudio = clip.type === 'audio';
    const isVideo = clip.type === 'video';
    const typeIcon = isAudio ? 'music' : clip.type === 'image' ? 'image' : 'video';
    const clipName = clip.name || (clip.sourcePath ? clip.sourcePath.split(/[\\/]/).pop() : 'klip');

    // Multi-select: tabs/controls reflect the WHOLE selection. No per-clip Transform
    // for multi; color/opacity only when the selection is purely visual (no audio);
    // mixed (video+audio) → only Sound (volume/fade) + speed.
    const multi = selMeta && selMeta.count > 1;
    const selHasAudio = multi ? selMeta.anyAudio : isAudio;
    const selHasVideo = multi ? selMeta.anyVideo : isVideo;
    const showOpacity = !selHasAudio;                 // opacity is visual-only
    const showSpeed = selHasVideo || selHasAudio;     // images have no speed
    let TABS;
    if (multi) {
      if (selMeta.mixed || (selHasAudio && !selHasVideo && !selMeta.anyImage)) TABS = ['sound', 'effects'];
      else TABS = selHasVideo ? ['sound', 'color', 'effects'] : ['color', 'effects'];   // all-visual
    } else {
      TABS = isAudio ? ['sound', 'effects'] : isVideo ? ['transform', 'sound', 'color', 'effects'] : ['transform', 'color', 'effects'];
    }
    if (!TABS.includes(tab)) tab = TABS[0];
    const LBL = { transform: t('Dönüşüm'), sound: t('Ses'), color: t('Renk'), effects: t('Efekt') };

    const fm = clip.crop ? 'crop' : (clip.fitMode || 'fit');
    const volPct = Math.round((clip.muted ? 0 : (clip.volume != null ? clip.volume : 1)) * 100);
    const speed = clip.speed || 1;

    const previewCard = () => `
      <div class="pp-prev">
        <div class="pp-prev-img" style="background:${clipFrameBg(clip)};filter:${cssColorFilter(clip)};opacity:${(clip.opacity ?? 100) / 100};"></div>
        <div class="pp-prev-sel"><span class="cnr a"></span><span class="cnr b"></span><span class="cnr c"></span><span class="cnr d"></span></div>
      </div>`;
    const ccRow = (key, label, val, min, max, unit, def) =>
      `<div class="cc-row" data-key="${key}" data-def="${def}" data-unit="${unit}">
        <span class="cc-k">${label}</span>
        <input class="slider cc-slider" type="range" min="${min}" max="${max}" value="${val}">
        <span class="preadout mono ${val !== def ? 'chg' : ''}">${val}${unit}</span>
      </div>`;

    let body = '';
    if (tab === 'transform') {
      const resetRow = clip.transform
        ? `<button class="panel-action-btn" id="transform-reset" style="width:100%;margin-top:10px">${icon('fit', 16)} ${t('Tam ekrana sıfırla')}</button>` : '';
      body = `${previewCard()}
        <div class="psec">
          <span class="label">${t('Sığdırma')}</span>
          <div class="pp-segfit">
            <button class="${fm === 'fit' ? 'on' : ''}" data-fit="fit">${icon('fit', 15)} ${t('Sığdır')}</button>
            <button class="${fm === 'fill' ? 'on' : ''}" data-fit="fill">${icon('fill', 15)} ${t('Doldur')}</button>
            <button class="${fm === 'crop' ? 'on' : ''}" data-fit="crop">${icon('crop', 15)} ${t('Kırp')}</button>
          </div>${resetRow}
        </div>`;
    } else if (tab === 'sound') {
      if (clip.detachedAudioId) {
        body = `<div class="pp-detached">
            <div class="pp-detached-ico">${icon('detach', 30)}</div>
            <div class="pp-detached-title">${t('Ses ayrıldı')}</div>
            <div class="pp-detached-sub">${t('Yalnızca bu klibin sesi geri yüklenir. Ayrılan ses parçası etkilenmez (ayrı silinebilir).')}</div>
            <button class="pp-restore-btn" id="restore">${t('Sesi kurtar')}</button>
          </div>`;
      } else {
        const dur = isAudio || isVideo ? (clip.outSec - clip.inSec) / (clip.speed || 1) : 0;
        const fmax = Math.max(1, Math.min(10, Math.round(dur || 1)));
        const fi = clip.fadeIn || 0, fo = clip.fadeOut || 0;
        body = `<div class="psec"><div class="prow">
            <button class="icon-btn" id="mute" style="${clip.muted ? 'color:var(--accent)' : ''}">${icon(clip.muted ? 'mute' : 'volume', 16)}</button>
            <input class="slider audio" id="vol" type="range" min="0" max="200" value="${volPct}">
            <span class="preadout mono" id="vol-readout">${volPct}%</span>
          </div></div>
          <div class="psec pp-fade" data-fadedur="${dur}">
            <span class="label">${t('Geçiş (Fade)')}</span>
            ${fadeWaveSvg(fi, fo, dur)}
            <div class="pp-fade-row">
              <span class="cc-k">${t('Açılış')}</span>
              <input class="slider" id="fade-in" type="range" min="0" max="${fmax}" step="0.1" value="${fi}">
              <span class="preadout mono ${fi ? 'chg' : ''}" id="fade-in-out">${fi.toFixed(1)}s</span>
            </div>
            <div class="pp-fade-row">
              <span class="cc-k">${t('Kapanış')}</span>
              <input class="slider" id="fade-out" type="range" min="0" max="${fmax}" step="0.1" value="${fo}">
              <span class="preadout mono ${fo ? 'chg' : ''}" id="fade-out-out">${fo.toFixed(1)}s</span>
            </div>
          </div>`;
      }
    } else if (tab === 'color') {
      const C_PRESETS = [['reset', t('Sıfırla')], ['vivid', t('Canlı')], ['cinematic', t('Sinematik')],
        ['warm', t('Sıcak')], ['cold', t('Soğuk')], ['vintage', t('Vintage')], ['punch', t('Sert')]];
      body = `${previewCard()}
        <div class="psec">
          <span class="label">${t('Hazır look')}</span>
          <div class="speedpills pp-cpresets">${C_PRESETS.map(([id, l]) => `<button class="speedpill" data-cpreset="${id}">${l}</button>`).join('')}</div>
        </div>
        <div class="psec cc">
          ${ccRow('brightness', t('Parlaklık'), clip.brightness ?? 100, 40, 160, '%', 100)}
          ${ccRow('contrast', t('Kontrast'), clip.contrast ?? 100, 40, 160, '%', 100)}
          ${ccRow('saturation', t('Doygunluk'), clip.saturation ?? 100, 0, 200, '%', 100)}
          ${ccRow('temp', t('Sıcaklık'), clip.temp ?? 0, -100, 100, '', 0)}
        </div>`;
    } else if (tab === 'effects') {
      const speedSec = showSpeed ? `<div class="psec">
          <span class="label">${t('Hız')}</span>
          <div class="prow">${icon('speed', 16)}
            <input class="slider" id="speed" type="range" min="0.25" max="3" step="0.05" value="${speed}">
            <span class="preadout mono" id="speed-readout">${speed.toFixed(2)}×</span>
          </div>
          <div class="speedpills">${SPEEDS.map((s) => `<button class="speedpill ${Math.abs(speed - s) < 0.001 ? 'on' : ''}" data-speed="${s}">${s}×</button>`).join('')}</div>
        </div>` : '';
      const opacitySec = showOpacity ? `<div class="psec cc">${ccRow('opacity', t('Opaklık'), clip.opacity ?? 100, 0, 100, '%', 100)}</div>` : '';
      // Transition IN (xfade from the previous clip on the same track). Single visual clip only.
      const TR_TYPES = [['none', t('Yok')], ['fade', t('Çözülme')], ['fadeblack', t('Karartma')],
        ['slideright', t('Kaydır')], ['wiperight', t('Silme')], ['circleopen', t('Daire')]];
      const tr = clip.transitionIn;
      const curTr = tr ? tr.type : 'none';
      const trDur = tr ? (tr.durationSec || 0.5) : 0.5;
      const transitionSec = (!multi && (isVideo || clip.type === 'image')) ? `<div class="psec">
          <span class="label">${t('Geçiş')} <span class="pp-hint">${t('(önceki klipten)')}</span></span>
          <div class="speedpills pp-trtypes">${TR_TYPES.map(([v, l]) => `<button class="speedpill ${curTr === v ? 'on' : ''}" data-tr="${v}">${l}</button>`).join('')}</div>
          <div class="prow pp-trdur" style="${curTr === 'none' ? 'display:none' : ''}">
            <span class="cc-k">${t('Süre')}</span>
            <input class="slider" id="tr-dur" type="range" min="0.2" max="2" step="0.1" value="${trDur}">
            <span class="preadout mono" id="tr-dur-out">${trDur.toFixed(1)}s</span>
          </div>
        </div>` : '';
      body = `${speedSec}${opacitySec}${transitionSec}`;
    }

    return `
      <div class="panel-body pp-e">
        <div class="panel-clipname ${isAudio ? 'audio' : ''}">
          <span class="dot"></span>${icon(multi ? 'duplicate' : typeIcon, 14)}
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${multi ? `${selMeta.count} ${t('klip seçili')}` : clipName}</span>
        </div>
        <div class="pp-subtabs">${TABS.map((id) => `<button class="${tab === id ? 'on' : ''}" data-tab="${id}">${LBL[id]}</button>`).join('')}</div>
        <div class="pp-tabcontent">${body}</div>
      </div>
      <div class="pp-actionbar">
        <button class="ico" id="split" title="${t('Böl (C)')}">${icon('split', 16)}</button>
        <button class="ico" id="duplicate" title="${t('Çoğalt (Ctrl+D)')}">${icon('duplicate', 16)}</button>
        ${(isVideo && clip.hasAudio !== false && !clip.detachedAudioId) ? `<button class="ico" id="detach" title="${t('Ses ayır (Shift+S)')}">${icon('detach', 16)}</button>` : ''}
        <button class="ico danger" id="del" title="${t('Sil (Del)')}">${icon('trash', 16)}</button>
      </div>`;
  }

  function render(clip, meta) {
    if (meta !== undefined) selMeta = meta || { count: 0 };   // keep across internal re-renders (tab/theme)
    // Preserve the tab-content scroll across SAME-clip re-renders (editing a text property
    // re-renders the whole panel) so the user isn't bounced back to the top each change.
    const _kpScroll = (clip && lastClipId === clip.id) ? (container.querySelector('.pp-tabcontent')?.scrollTop || 0) : 0;
    lastClipId = clip ? clip.id : null;
    container.classList.toggle('collapsed', collapsed);
    container.classList.toggle('dual', collapsed);
    if (collapsed) {
      container.innerHTML = `
        <div class="rail-sec top" data-open="properties" title="${t('Özellikler panelini aç')}">
          <span class="rail-toggle">${icon('chevronLeft', 15)}</span>
          <div class="rail-label">${t('Özellikler')}</div>
        </div>
        <div class="rail-sec bottom" data-open="settings" title="${t('Ayarlar panelini aç')}">
          <div class="rail-label">${t('Ayarlar')}</div>
          <span class="rail-toggle gear">${icon('gear', 15)}</span>
        </div>`;
      container.querySelectorAll('.rail-sec').forEach((s) => {
        s.onclick = () => { view = s.dataset.open; collapsed = false; handlers.onToggleCollapse(false); };
      });
      return;
    }

    container.innerHTML = `
      <div class="panel-head">
        <div class="paneltabs">
          <button class="${view === 'properties' ? 'on' : ''}" data-view="properties">${t('Özellikler')}</button>
          <button class="${view === 'settings' ? 'on' : ''}" data-view="settings">${t('Ayarlar')}</button>
        </div>
        <button class="rail-toggle sm panel-collapse-btn" title="${t('Paneli kapat')}">${icon('chevronRight', 15)}</button>
      </div>
      ${view === 'settings' ? settingsHtml() : propsHtml(clip)}`;

    // head wiring
    container.querySelector('.panel-collapse-btn').onclick = () => { collapsed = true; handlers.onToggleCollapse(true); };
    container.querySelectorAll('.paneltabs button').forEach((b) => {
      b.onclick = () => { view = b.dataset.view; render(clip); };
    });

    if (view === 'settings') {
      container.querySelectorAll('.lang-seg button').forEach((b) => { b.onclick = () => handlers.onLang(b.dataset.lang); });
      container.querySelectorAll('.themesw').forEach((b) => { b.onclick = () => { accent = b.dataset.accent; handlers.onTheme(accent); render(clip); }; });
      const sc = container.querySelector('#open-shortcuts'); if (sc) sc.onclick = () => handlers.onOpenShortcuts();
      return;
    }

    if (!clip) return;

    container.querySelectorAll('.pp-subtabs button').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; render(clip); }; });
    container.querySelectorAll('.pp-segfit button').forEach((b) => { b.onclick = () => handlers.onFit(b.dataset.fit); });
    const trBtn = container.querySelector('#transform-reset'); if (trBtn) trBtn.onclick = () => handlers.onTransformReset();

    const vol = container.querySelector('#vol');
    if (vol) {
      const vr = container.querySelector('#vol-readout');
      vol.oninput = (e) => { const v = Number(e.target.value); vr.textContent = v + '%'; handlers.onVolumeLive(v / 100); };
      vol.onchange = (e) => handlers.onVolumeCommit(Number(e.target.value) / 100);
    }
    const muteBtn = container.querySelector('#mute'); if (muteBtn) muteBtn.onclick = () => handlers.onMute();
    const fin = container.querySelector('#fade-in');
    const fout = container.querySelector('#fade-out');
    const fadeSec = container.querySelector('.pp-fade');
    const redrawFadeWave = () => {
      if (!fadeSec || !fin || !fout) return;
      const dur = Number(fadeSec.dataset.fadedur) || 1;
      const pts = fadeEnvPoints(Number(fin.value), Number(fout.value), dur);
      const env = fadeSec.querySelector('.ffw-env'), line = fadeSec.querySelector('.ffw-line');
      if (env) env.setAttribute('points', pts);
      if (line) line.setAttribute('points', pts);
    };
    if (fin) {
      const o = container.querySelector('#fade-in-out');
      fin.oninput = (e) => { const v = Number(e.target.value); o.textContent = v.toFixed(1) + 's'; o.classList.toggle('chg', v > 0); redrawFadeWave(); };
      fin.onchange = (e) => handlers.onFadeCommit({ fadeIn: Number(e.target.value) });
    }
    if (fout) {
      const o = container.querySelector('#fade-out-out');
      fout.oninput = (e) => { const v = Number(e.target.value); o.textContent = v.toFixed(1) + 's'; o.classList.toggle('chg', v > 0); redrawFadeWave(); };
      fout.onchange = (e) => handlers.onFadeCommit({ fadeOut: Number(e.target.value) });
    }
    const restoreBtn = container.querySelector('#restore'); if (restoreBtn) restoreBtn.onclick = () => handlers.onRestoreAudio();

    const sp = container.querySelector('#speed');
    if (sp) {
      const sr = container.querySelector('#speed-readout');
      sp.oninput = (e) => { const s = Number(e.target.value); sr.textContent = s.toFixed(2) + '×'; handlers.onSpeedLive(s); };
      sp.onchange = (e) => handlers.onSpeedCommit(Number(e.target.value));
    }
    container.querySelectorAll('.speedpill[data-speed]').forEach((b) => { b.onclick = () => handlers.onSpeedCommit(Number(b.dataset.speed)); });

    // Transition IN: pick a type (commits with the current/default duration), then the
    // duration slider tweaks it. handlers.onTransition(null) clears it.
    container.querySelectorAll('.pp-trtypes button').forEach((b) => {
      b.onclick = () => {
        const v = b.dataset.tr;
        const durEl = container.querySelector('#tr-dur');
        const d = durEl ? Number(durEl.value) : 0.5;
        handlers.onTransition(v === 'none' ? null : { type: v, durationSec: d });
      };
    });
    const trDur = container.querySelector('#tr-dur');
    if (trDur) {
      const out = container.querySelector('#tr-dur-out');
      trDur.oninput = (e) => { out.textContent = Number(e.target.value).toFixed(1) + 's'; };
      trDur.onchange = (e) => { const cur = clip.transitionIn; if (cur) handlers.onTransition({ type: cur.type, durationSec: Number(e.target.value) }); };
    }

    const card = container.querySelector('.pp-prev-img');
    container.querySelectorAll('.pp-cpresets button').forEach((b) => {
      b.onclick = () => handlers.onColorCommit({ ...COLOR_PRESETS[b.dataset.cpreset] });
    });
    container.querySelectorAll('.cc-row').forEach((row) => {
      const key = row.dataset.key, def = Number(row.dataset.def), unit = row.dataset.unit;
      const slider = row.querySelector('.cc-slider'), out = row.querySelector('.preadout');
      slider.oninput = (e) => {
        const v = Number(e.target.value);
        out.textContent = v + unit; out.classList.toggle('chg', v !== def);
        if (card) { const m = { ...clip, [key]: v }; card.style.filter = cssColorFilter(m); card.style.opacity = (m.opacity ?? 100) / 100; }
        handlers.onColorLive({ [key]: v });
      };
      slider.onchange = (e) => handlers.onColorCommit({ [key]: Number(e.target.value) });
      out.ondblclick = () => { slider.value = def; slider.dispatchEvent(new Event('input')); handlers.onColorCommit({ [key]: def }); };
    });

    // ── Text clip controls ──────────────────────────────────────────────
    const ta = container.querySelector('#txt-content');
    if (ta) { ta.oninput = () => handlers.onTextLive({ text: ta.value }); ta.onchange = () => handlers.onTextEdit({ text: ta.value }); }
    const fontSel = container.querySelector('#txt-font');
    if (fontSel) fontSel.onchange = () => handlers.onTextEdit({ font: fontSel.value });
    const boldBtn = container.querySelector('#txt-bold');
    if (boldBtn) boldBtn.onclick = () => handlers.onTextEdit({ bold: !clip.bold });
    const sizeEl = container.querySelector('#txt-size');
    if (sizeEl) {
      const o = container.querySelector('#txt-size-out');
      sizeEl.oninput = () => { o.textContent = sizeEl.value + '%'; handlers.onTextLive({ fontFrac: Number(sizeEl.value) / 100 }); };
      sizeEl.onchange = () => handlers.onTextEdit({ fontFrac: Number(sizeEl.value) / 100 });
    }
    const colorEl = container.querySelector('#txt-color');
    if (colorEl) { colorEl.oninput = () => handlers.onTextLive({ color: colorEl.value }); colorEl.onchange = () => handlers.onTextEdit({ color: colorEl.value }); }

    // Outline: toggle pill (commits + re-renders so the color/width controls enable),
    // colour picker, and a width slider (fraction of font size, em). Mirror the live/commit
    // split used by the other text controls so preview updates instantly + history records.
    const outlineBtn = container.querySelector('#txt-outline');
    if (outlineBtn) outlineBtn.onclick = () => handlers.onTextEdit({ outline: !clip.outline });
    const ocEl = container.querySelector('#txt-outline-color');
    if (ocEl) { ocEl.oninput = () => handlers.onTextLive({ outlineColor: ocEl.value }); ocEl.onchange = () => handlers.onTextEdit({ outlineColor: ocEl.value }); }
    const owEl = container.querySelector('#txt-outline-width');
    if (owEl) {
      const oo = container.querySelector('#txt-outline-width-out');
      owEl.oninput = () => { if (oo) oo.textContent = Math.round(Number(owEl.value) * 100) + '%'; handlers.onTextLive({ outlineWidth: Number(owEl.value) }); };
      owEl.onchange = () => handlers.onTextEdit({ outlineWidth: Number(owEl.value) });
    }

    const splitBtn = container.querySelector('#split'); if (splitBtn) splitBtn.onclick = () => handlers.onSplit();
    const dupBtn = container.querySelector('#duplicate'); if (dupBtn) dupBtn.onclick = () => handlers.onDuplicate();
    const delBtn = container.querySelector('#del'); if (delBtn) delBtn.onclick = () => handlers.onDelete();
    const dt = container.querySelector('#detach'); if (dt) dt.onclick = () => handlers.onDetachAudio();
    const _tc = container.querySelector('.pp-tabcontent'); if (_tc && _kpScroll) _tc.scrollTop = _kpScroll;
  }

  return { render, setAccent, isCollapsed: () => collapsed };
}
