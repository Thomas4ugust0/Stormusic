const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('stormusicDesktop', {
  setCompact: (compact) => ipcRenderer.invoke('stormusic:set-compact', compact),
  getAppInfo: () => ipcRenderer.invoke('stormusic:app-info'),
  checkUpdate: (channel) => ipcRenderer.invoke('stormusic:update-check', channel),
  installUpdate: (remote) => ipcRenderer.invoke('stormusic:update-install', remote),
  getUpdateStatus: () => ipcRenderer.invoke('stormusic:update-status'),
})
