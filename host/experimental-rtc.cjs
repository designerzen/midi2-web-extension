'use strict';
// Development-only prototype. Loaded by the transport lab, not the desktop app.
const { RTCPeerConnection } = require('werift');

async function createExperimentalRTC({ offer, onMessage, onClose }) {
  const peer = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false, iceUseIpv6: false });
  let midi, expression, closed = false;
  const loss = { oneIn: 0, datagrams: 0, dropped: 0 };
  let randomState = 0x12345678;
  const close = async () => { if (closed) return; closed = true; clearTimeout(timeout); await peer.close(); };
  const timeout = setTimeout(() => { close().catch(() => {}); onClose(); }, 15000);
  peer.connectionStateChange.subscribe(state => {
    if (state === 'connected') clearTimeout(timeout);
    if (!closed && ['failed', 'closed'].includes(state)) onClose();
  });
  peer.onDataChannel.subscribe(channel => {
    if (channel.label === 'midi' && !midi && channel.ordered && channel.maxRetransmits == null && channel.maxPacketLifeTime == null) {
      midi = channel;
      channel.onMessage.subscribe(data => onMessage(data.toString()));
      channel.stateChange.subscribe(state => { if (!closed && state === 'closed') onClose(); });
    } else if (channel.label === 'expression-probe' && !expression && !channel.ordered && channel.maxPacketLifeTime === 5 && channel.maxRetransmits == null) {
      expression = channel;
      // Only numbered diagnostic probes use this unreliable channel, never MIDI.
      channel.onMessage.subscribe(data => {
        if (data.length <= 256 && channel.readyState === 'open' && channel.bufferedAmount < 65536) channel.send(data);
      });
    } else channel.close();
  });
  try {
    await peer.setRemoteDescription({ type: 'offer', sdp: offer });
    await peer.setLocalDescription(await peer.createAnswer());
    // Test-only impairment after encryption, before ICE sends application
    // datagrams. STUN/consent checks use a different path and remain intact.
    for (const transport of peer.iceTransports) {
      const send = transport.connection.send.bind(transport.connection);
      transport.connection.send = async data => {
        if (loss.oneIn) {
          loss.datagrams++;
          randomState ^= randomState << 13; randomState ^= randomState >>> 17; randomState ^= randomState << 5;
          if ((randomState >>> 0) % loss.oneIn === 0) { loss.dropped++; return; }
        }
        await send(data);
      };
    }
    return {
      answer: peer.localDescription.sdp,
      get ready() { return midi?.readyState === 'open'; },
      get bufferedAmount() { return midi?.bufferedAmount || 0; },
      send(data) { if (midi?.readyState !== 'open') throw new Error('WebRTC MIDI channel closed'); midi.send(data); },
      configureLoss(oneIn = 0) {
        if (!Number.isInteger(oneIn) || oneIn < 0 || oneIn === 1) throw new Error('Loss interval must be 0 (off) or at least 2');
        Object.assign(loss, { oneIn, datagrams: 0, dropped: 0 }); randomState = 0x12345678;
      },
      lossStats() { return { ...loss }; },
      close
    };
  } catch (error) { await close(); throw error; }
}
module.exports = { createExperimentalRTC };
