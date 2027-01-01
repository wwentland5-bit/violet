// Preload for the "What did I miss?" card
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('missed', {
  onCard: (fn) => ipcRenderer.on('missed:card', (_e, c) => fn(c || {})),
  open: () => ipcRenderer.send('missed:open'),
  close: () => ipcRenderer.send('missed:close'),
  size: (h) => ipcRenderer.send('missed:size', Math.round(Number(h) || 0))
});
