'use strict';
const WebSocket = require('ws');
const { PROTOCOL } = require('../shared/protocol.cjs');
const ORIGIN = 'chrome-extension://' + 'a'.repeat(32);
// A stand-in for the extension's service worker.
async function connect(port, { origin = ORIGIN, token, hello = true, headers } = {}) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`, { origin, headers });
  const messages = [], waiters = [];
  let closed = null, id = 0;
  socket.on('message', data => {
    const message = JSON.parse(data);
    const index = waiters.findIndex(waiter => waiter.match(message));
    if (index < 0) messages.push(message); else waiters.splice(index, 1)[0].resolve(message);
  });
  const done = new Promise(resolve => socket.on('close', code => { closed = code; resolve(code); for (const waiter of waiters.splice(0)) waiter.reject(new Error('Socket closed ' + code)); }));
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  socket.on('error', () => {});
  const send = message => socket.send(JSON.stringify(message));
  const next = (match = () => true) => new Promise((resolve, reject) => {
    const index = messages.findIndex(match);
    if (index >= 0) { resolve(messages.splice(index, 1)[0]); return; }
    if (closed !== null) { reject(new Error('Socket closed ' + closed)); return; }
    waiters.push({ match, resolve, reject });
  });
  const request = payload => { const requestId = ++id; send({ ...payload, id: requestId }); return next(message => message.id === requestId); };
  if (hello) send({ type: 'hello', protocol: PROTOCOL, token });
  return { socket, messages, send, next, request, done, close: () => socket.close() };
}
module.exports = { connect, ORIGIN };
