const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gitReview', {
  repository: () => ipcRenderer.invoke('repository'),
  changes: () => ipcRenderer.invoke('changes'),
  diff: filePath => ipcRenderer.invoke('diff', filePath),
  chooseRepository: () => ipcRenderer.invoke('choose-repository'),
});
