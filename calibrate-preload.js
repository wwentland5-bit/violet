// Preload for the Self-test click screen: only reports where clicks landed.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('cal', { click: (x, y) => ipcRenderer.send('cal:click', { x: Number(x) || 0, y: Number(y) || 0 }) });
