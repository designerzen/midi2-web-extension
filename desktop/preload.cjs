const { contextBridge, ipcRenderer } = require('electron');
const invoke = channel => value => ipcRenderer.invoke(channel, value);
contextBridge.exposeInMainWorld('bridge', {
  status: invoke('status'), approve: invoke('approve'), deny: invoke('deny'), revoke: invoke('revoke'),
  settings: invoke('settings'), openExtensionFolder: invoke('extension-folder'), hide: invoke('hide'),
  onChange: callback => { ipcRenderer.on('changed', () => callback()); }
});
