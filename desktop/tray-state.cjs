'use strict';
// Tray icon status: red when no browser is connected, orange while one is being
// connected (or the bridge is starting), green when connected, flashing with data.

function trayState({ listening, error, connected, connecting }) {
  if (!listening) return error ? 'red' : 'orange';
  if (connecting) return 'orange';
  return connected ? 'green' : 'red';
}

class TrayIndicator {
  constructor(show, { interval = 150, now = Date.now } = {}) {
    Object.assign(this, { show, interval, now });
    this.state = 'red'; this.shown = 'red'; this.timer = null; this.last = 0;
  }
  set(state) {
    this.state = state;
    if (state !== 'green') this.stop();
    if (!this.timer) this.paint(state);
  }
  // Called for every packet, so it only starts a timer; the timer does the drawing.
  activity() {
    if (this.state !== 'green') return;
    this.last = this.now();
    if (this.timer) return;
    this.paint('flash');
    this.timer = setInterval(() => this.tick(), this.interval);
    this.timer.unref?.();
  }
  tick() {
    if (this.now() - this.last >= this.interval * 2) { this.stop(); this.paint(this.state); }
    else this.paint(this.shown === 'flash' ? 'green' : 'flash');
  }
  paint(name) {
    if (name === this.shown) return;
    this.shown = name; this.show(name);
  }
  stop() { clearInterval(this.timer); this.timer = null; }
}

module.exports = { trayState, TrayIndicator };
