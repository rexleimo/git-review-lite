const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gitReview', {
  repository: () => ipcRenderer.invoke('repository'),
  changes: () => ipcRenderer.invoke('changes'),
  diff: filePath => ipcRenderer.invoke('diff', filePath),
  saveMerge: (filePath, choices) => ipcRenderer.invoke('save-merge', { filePath, choices }),
  mergeModel: filePath => ipcRenderer.invoke('merge-model', filePath),
  saveMergeResult: (filePath, content) => ipcRenderer.invoke('save-merge-result', { filePath, content }),
  chooseRepository: () => ipcRenderer.invoke('choose-repository'),
});
