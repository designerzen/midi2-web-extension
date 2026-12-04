const { contextBridge, ipcRenderer } = require('electron');
const invoke = channel => value => ipcRenderer.invoke(channel, value);
contextBridge.exposeInMainWorld('bridge', {
  status: invoke('status'), approve: invoke('approve'), deny: invoke('deny'), revoke: invoke('revoke'),
  settings: invoke('settings'), openExtensionFolder: invoke('extension-folder'), copyExtensionsAddress: invoke('copy-extensions-address'), update: invoke('update'),
  onChange: callback => { ipcRenderer.on('changed', () => callback()); }
});
