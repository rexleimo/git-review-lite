const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gitReview', {
  repository: () => ipcRenderer.invoke('repository'),
  changes: () => ipcRenderer.invoke('changes'),
  diff: filePath => ipcRenderer.invoke('diff', filePath),
  saveMerge: (filePath, choices) => ipcRenderer.invoke('save-merge', { filePath, choices }),
  chooseRepository: () => ipcRenderer.invoke('choose-repository'),
});
