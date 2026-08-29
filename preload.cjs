const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Single persistent progress listener — onExportProgress just swaps the callback,
// so repeated exports don't accumulate IPC listeners (leak / MaxListenersExceeded).
let _progressCb = null;
ipcRenderer.on('export-progress', (_e, pct) => { if (_progressCb) _progressCb(pct); });

contextBridge.exposeInMainWorld('samet', {
  importFiles: () => ipcRenderer.invoke('import-files'),
  probeMedia: (p) => ipcRenderer.invoke('probe-media', p),
  readFileBytes: (p) => ipcRenderer.invoke('read-file-bytes', p),
  makeThumbnail: (p) => ipcRenderer.invoke('make-thumbnail', p),
  chooseOutput: (name) => ipcRenderer.invoke('choose-output', name),
  exportProject: (req) => ipcRenderer.invoke('export-project', req),
  cancelExport: () => ipcRenderer.send('cancel-export'),
  onExportProgress: (cb) => { _progressCb = cb; },
  getPathForFile: (file) => webUtils.getPathForFile(file),
  makeFilmstrip: (src, durationSec, count) => ipcRenderer.invoke('make-filmstrip', src, durationSec, count),
  makeWindowStrip: (src, inSec, outSec, count) => ipcRenderer.invoke('make-window-strip', src, inSec, outSec, count),
  saveProject: (content) => ipcRenderer.invoke('save-project', content),
  openProject: () => ipcRenderer.invoke('open-project'),
  // Which of these source paths are not on this machine (a project opened elsewhere).
  checkMedia: (paths) => ipcRenderer.invoke('check-media', paths),
  // Packaging: project + the footage it uses, in one folder you can send to someone.
  choosePackageDir: () => ipcRenderer.invoke('choose-package-dir'),
  copyPackageMedia: (destDir, plan) => ipcRenderer.invoke('copy-package-media', destDir, plan),
  writePackageProject: (destDir, content) => ipcRenderer.invoke('write-package-project', destDir, content),
  onPackageProgress: (cb) => ipcRenderer.on('package-progress', (_e, p) => cb(p)),
  analyzeAudio: (src) => ipcRenderer.invoke('analyze-audio', src),
  // "Samet ile aç" (Explorer right-click / file association): main sends the path.
  onOpenFile: (cb) => ipcRenderer.on('open-file', (_e, p) => cb(p)),
  revealFile: (p) => ipcRenderer.invoke('reveal-file', p),
  detectEncoder: () => ipcRenderer.invoke('detect-encoder'),
  setDirty: (v) => ipcRenderer.send('set-dirty', v),
  // Styled unsaved-changes close guard: main asks, renderer answers ('close'|'cancel').
  onConfirmClose: (cb) => ipcRenderer.on('confirm-close', () => cb()),
  closeChoice: (choice) => ipcRenderer.send('app-close-choice', choice),
});
