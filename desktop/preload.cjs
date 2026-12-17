const { contextBridge, ipcRenderer } = require('electron');
const invoke = channel => value => ipcRenderer.invoke(channel, value);
contextBridge.exposeInMainWorld('bridge', {
  status: invoke('status'), approve: invoke('approve'), deny: invoke('deny'), revoke: invoke('revoke'),
  copyConnectionAddress: invoke('copy-connection-address'),
  deviceSearch: invoke('device-search'), deviceProfile: invoke('device-profile'), deviceSelect: invoke('device-select'), deviceDocumentation: invoke('device-documentation'), deviceProbe: invoke('device-probe'),
  settings: invoke('settings'), openExtensionFolder: invoke('extension-folder'), copyExtensionsAddress: invoke('copy-extensions-address'), update: invoke('update'),
  instrumentStart: invoke('instrument-start'), instrumentStop: invoke('instrument-stop'), instrumentMonitor: invoke('instrument-monitor'), instrumentSay: invoke('instrument-say'),
  instrumentConfig: invoke('instrument-config'), instrumentRandomize: invoke('instrument-randomize'),
  onAssistiveText: callback => { ipcRenderer.on('assistive-text', (_event, message) => callback(message)); },
  onChange: callback => { ipcRenderer.on('changed', () => callback()); }
});
