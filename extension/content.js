(() => {
  'use strict';
  let port = null;
  // Reconnect on demand: the worker may have restarted or reapplied this site's grant.
  function relay() {
    if (port) return port;
    const next = chrome.runtime.connect({ name: 'midi2-page' });
    next.onMessage.addListener(message => window.postMessage({ ...message, channel: 'midi2-extension' }, location.origin));
    next.onDisconnect.addListener(() => {
      if (port === next) port = null;
      window.postMessage({ channel: 'midi2-extension', event: 'offline', message: 'MIDI access changed or the extension disconnected' }, location.origin);
    });
    return port = next;
  }
  relay();
  window.addEventListener('message', event => {
    const message = event.data;
    if (event.source !== window || event.origin !== location.origin || message?.channel !== 'midi2-page') return;
    if (message.probe) { window.postMessage({ channel: 'midi2-extension', ready: true }, location.origin); return; }
    if (JSON.stringify(message).length > 2048) return;
    try { relay().postMessage(message); }
    catch { window.postMessage({ channel: 'midi2-extension', id: message.id, error: { name: 'NotAllowedError', message: 'Extension unavailable; reload this page' } }, location.origin); }
  });
})();
