// Preload for the floating Live bar (Settings → Experimental → Live control).
// Only what the bar needs: send text, stop, mic, clear drawings, close, resize.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('bar', {
  send: (text) => ipcRenderer.invoke('bar:send', String(text || '')),
  stop: () => ipcRenderer.invoke('bar:stop'),
  mic: (on) => ipcRenderer.invoke('bar:mic', on),
  clear: () => ipcRenderer.invoke('bar:clear'),
  close: () => ipcRenderer.invoke('bar:close'),
  saveReplay: () => ipcRenderer.invoke('bar:save-replay'),
  size: (h) => ipcRenderer.send('bar:size', Math.round(Number(h) || 0)),
  onState: (fn) => ipcRenderer.on('bar:state', (_e, s) => fn(s || {})),
  onFocusInput: (fn) => ipcRenderer.on('bar:focus', () => fn())
});
