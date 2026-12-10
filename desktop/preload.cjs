const { contextBridge, ipcRenderer } = require('electron');
const invoke = channel => value => ipcRenderer.invoke(channel, value);
contextBridge.exposeInMainWorld('bridge', {
  status: invoke('status'), approve: invoke('approve'), deny: invoke('deny'), revoke: invoke('revoke'),
  copyConnectionAddress: invoke('copy-connection-address'),
  settings: invoke('settings'), openExtensionFolder: invoke('extension-folder'), copyExtensionsAddress: invoke('copy-extensions-address'), update: invoke('update'),
  instrumentStart: invoke('instrument-start'), instrumentStop: invoke('instrument-stop'), instrumentMonitor: invoke('instrument-monitor'),
  instrumentConfig: invoke('instrument-config'), instrumentRandomize: invoke('instrument-randomize'),
  onChange: callback => { ipcRenderer.on('changed', () => callback()); }
});
