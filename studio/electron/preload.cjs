const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('studioDesktop', {
  isElectron: true,
  selectFolder: () => ipcRenderer.invoke('studio:select-folder'),
  openPath: (targetPath) => ipcRenderer.invoke('studio:open-path', targetPath),
});
