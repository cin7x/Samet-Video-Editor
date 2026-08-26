// i18n.js — gettext-style TR/EN. The Turkish source string IS the key; English
// is looked up from EN. Missing keys fall back to Turkish (graceful), never break.
// Wrap user-facing strings: t('Dışa aktar'). Persisted to localStorage.

const EN = {
  // topbar
  'İçe aktar': 'Import',
  'Dışa aktar': 'Export',
  'Aç': 'Open',
  'Kaydet': 'Save',
  'Oran': 'Ratio',
  // dialogs (recovery + close guard)
  'Kaydedilmemiş oturum': 'Unsaved session',
  'Önceki oturumdan kaydedilmemiş bir çalışma bulundu. Geri yüklensin mi?':
    'An unsaved session from last time was found. Restore it?',
  'Geri yükle': 'Restore',
  'Sil': 'Discard',
  'Kaydedilmemiş değişiklikler': 'Unsaved changes',
  'Projede kaydedilmemiş değişiklikler var. Yine de kapatılsın mı?':
    'This project has unsaved changes. Close anyway?',
  'Kaydet ve kapat': 'Save & close',
  // media bin
  'Medya': 'Media',
  'Ses': 'Audio',
  'Dosya ekle': 'Add file',
  'Henüz medya yok.': 'No media yet.',
  'Ses dosyası yok.': 'No audio yet.',
  'Medya panelini aç': 'Open media panel',
  // preview / dropzone
  'Videoyu buraya sürükle': 'Drop your video here',
  "içe aktar, sonra Medya'dan timeline'a sürükle": "import, then drag from Media onto the timeline",
  'Dosya Seç': 'Choose file',
  'Sığdır': 'Fit',
  'Doldur': 'Fill',
  'Kırp': 'Crop',
  'Tam ekran (önizleme)': 'Fullscreen (preview)',
  'Önizleme sesi': 'Preview volume',
  // panel — tabs + sections
  'Özellikler': 'Properties',
  'Ayarlar': 'Settings',
  'Dönüşüm': 'Transform',
  'Renk': 'Color',
  'Efekt': 'Effects',
  'Sığdırma': 'Fit',
  'Parlaklık': 'Brightness',
  'Kontrast': 'Contrast',
  'Doygunluk': 'Saturation',
  'Sıcaklık': 'Temperature',
  'Hız': 'Speed',
  'Opaklık': 'Opacity',
  'Geçiş (Fade)': 'Fade',
  'Açılış': 'Fade in',
  'Kapanış': 'Fade out',
  // text clip
  'Yazı': 'Text',
  'Yazı ekle': 'Add text',
  'Metin': 'Text',
  'Yazı tipi': 'Font',
  'Kalın': 'Bold',
  'Boyut': 'Size',
  // transition (effects tab)
  'Geçiş': 'Transition',
  '(önceki klipten)': '(from previous clip)',
  'Yok': 'None',
  'Çözülme': 'Dissolve',
  'Karartma': 'To black',
  'Kaydır': 'Slide',
  'Silme': 'Wipe',
  'Daire': 'Circle',
  'Süre': 'Duration',
  'klip seçili': 'clips selected',
  'Kapsam': 'Scope',
  'Tüm proje': 'Whole project',
  'Seçili klip': 'Selected clip',
  'İşlem süresi': 'Took',
  'Döngü (seçili klip / tümü)': 'Loop (selected clip / all)',
  'Katmanı göster': 'Show track',
  'Katmanı gizle': 'Hide track',
  'Sesi aç': 'Unmute',
  'Sesi kapat': 'Mute',
  'Kilitle': 'Lock',
  'Kilidi aç': 'Unlock',
  '1 kare geri  (←)': 'Back 1 frame  (←)',
  '1 kare ileri  (→)': 'Forward 1 frame  (→)',
  'Tam ekrana sıfırla': 'Reset to full frame',
  "Düzenlemek için timeline'dan bir klip seçin.": 'Select a clip from the timeline to edit.',
  // panel — detach/restore
  'Ses ayrıldı': 'Audio detached',
  'Yalnızca bu klibin sesi geri yüklenir. Ayrılan ses parçası etkilenmez (ayrı silinebilir).':
    "Only this clip's audio is restored. The detached audio track is left untouched (delete it separately).",
  'Sesi kurtar': 'Restore audio',
  // panel — action bar tooltips
  'Böl (C)': 'Split (C)',
  'Çoğalt (Ctrl+D)': 'Duplicate (Ctrl+D)',
  'Ses ayır (Shift+S)': 'Detach audio (Shift+S)',
  'Sil (Del)': 'Delete (Del)',
  // panel — settings
  'Dil': 'Language',
  'Editör teması': 'Editor theme',
  'Kısayollar': 'Shortcuts',
  'Kısayolları düzenle': 'Edit shortcuts',
  'varsayılan': 'default',
  'Paneli kapat': 'Collapse panel',
  'Paneli aç': 'Expand panel',
  'Daralt': 'Collapse',
  'Ayarlar panelini aç': 'Open settings panel',
  'Özellikler panelini aç': 'Open properties panel',
  // theme names
  'Ametist': 'Amethyst',
  'Okyanus': 'Ocean',
  'Zümrüt': 'Emerald',
  'Gün Batımı': 'Sunset',
  'Mercan': 'Coral',
  // timeline toolbar tooltips
  'Geri al  (Ctrl+Z)': 'Undo  (Ctrl+Z)',
  'Yinele  (Ctrl+Shift+Z)': 'Redo  (Ctrl+Shift+Z)',
  'Seçim aracı  (V)': 'Select tool  (V)',
  'Bıçak — tıklayıp kes': 'Blade — click to cut',
  'Mıknatıs / yapışma  (S)': 'Snap / magnet  (S)',
  'Oynatma çizgisinde böl': 'Split at playhead',
  'Çoğalt': 'Duplicate',
  'Sil': 'Delete',
  'Böl': 'Split',
  'Ses ayır': 'Detach audio',
  'Sesi aç': 'Unmute',
  'Sustur': 'Mute',
  'Başa': 'To start',
  'Oynat / Duraklat  (Boşluk)': 'Play / Pause  (Space)',
  'Sona': 'To end',
  'İşaretçi ekle  (M)': 'Add marker  (M)',
  'Uzaklaş': 'Zoom out',
  'Yakınlaş': 'Zoom in',
  'Pencereye sığdır': 'Fit to window',
  'Yakınlaştırma': 'Zoom',
  'Yakınlaştırma oranı': 'Zoom level',
  'İz ekle': 'Add track',
  'Medya öğesini sürükleyip buraya bırakın': 'Drag a media item and drop it here',
  'İşaretçi — kaldırmak için tıkla': 'Marker — click to remove',
  'Bu aralığı silin': 'Delete this gap',
  // export dialog
  'Videoyu dışa aktar': 'Export video',
  'Kaynaktan büyük — dosya şişer, detay artmaz': 'Larger than source — inflates the file, adds no detail',
  'Format': 'Format',
  'MP4 video': 'MP4 video',
  'GIF': 'GIF',
  'Çözünürlük': 'Resolution',
  'Orijinal (kopya)': 'Original (copy)',
  'Kare hızı (FPS)': 'Frame rate (FPS)',
  'Orijinal': 'Original',
  'Kodek': 'Codec',
  'H.264 (uyumlu)': 'H.264 (compatible)',
  'AV1 (küçük)': 'AV1 (smaller)',
  'Kalite': 'Quality',
  'Yüksek': 'High',
  'Dengeli': 'Balanced',
  'Küçük': 'Small',
  'Ses formatı': 'Audio format',
  'Kapat': 'Close',
  'Tamam': 'OK',
  'İptal': 'Cancel',
  'Yeniden kodlamasız kopya — en hızlı, ama en büyük dosya (kaynak bitrate korunur).':
    'Stream copy, no re-encode — fastest, but the largest file (source bitrate kept).',
  'AV1: ~%30 küçük, modern cihaz/tarayıcı için (çok eski cihazlar oynatamayabilir).':
    'AV1: ~30% smaller, for modern devices/browsers (very old devices may not play it).',
  // shortcuts editor
  'Değiştirmek için bir eyleme, sonra yeni tuş kombinasyonuna bas. Çakışmalar kırmızı çerçeveyle gösterilir.':
    'Click an action, then press the new key combination. Conflicts are shown with a red border.',
  'Bir tuşa bas…': 'Press a key…',
  'Varsayılana sıfırla': 'Reset to defaults',
  'Varsayılana': 'To default',
  // shortcut action labels (shortcut-map LABELS)
  'Oynat / Duraklat': 'Play / Pause',
  'Başa dön': 'Go to start',
  'Seçim aracı': 'Select tool',
  'Bıçak (böl) aracı': 'Blade (split) tool',
  'Snap (mıknatıs)': 'Snap (magnet)',
  'İşaretçi ekle': 'Add marker',
  'Geri al': 'Undo',
  'Yinele': 'Redo',
  // alerts / status
  'Açılamadı: ': "Couldn't open: ",
  'Kare alınamadı': "Couldn't grab a frame",
  'Geçersiz .samet dosyası: ': 'Invalid .samet file: ',
  "Klip timeline'a eklenemedi: ": 'Failed to add clip to the timeline: ',
  '✓ Bitti: ': '✓ Done: ',
  '✗ Hata: ': '✗ Error: ',
  // misc
  'Yakında': 'Soon',
};

const LS_KEY = 'samet-lang';
function loadLang() {
  try { const v = localStorage.getItem(LS_KEY); if (v === 'en' || v === 'tr') return v; } catch (_) {}
  return 'tr';
}
let LANG = loadLang();

export function t(s) { return LANG === 'en' ? (EN[s] != null ? EN[s] : s) : s; }
export function getLang() { return LANG; }
export function setLang(l) {
  LANG = l === 'en' ? 'en' : 'tr';
  try { localStorage.setItem(LS_KEY, LANG); } catch (_) {}
}
