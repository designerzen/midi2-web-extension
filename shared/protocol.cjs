'use strict';
const WORD_COUNTS = [1, 1, 1, 2, 2, 4, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4];
const PROTOCOL = 1;
const DEFAULT_PORT = 38620;
// Fixed by the public "key" in extension/manifest.json.
const EXTENSION_ID = 'olajdmiflcphnikanghoikhflmlgjehm';
const LAUNCHER_NAME = 'org.midi2bridge.launcher';
const QUIT_CODE = 4002;
function validateUMP(words) {
  if (!Array.isArray(words) || !words.length || words.length > 4 || words.some(w => !Number.isInteger(w) || w < 0 || w > 0xffffffff)) throw new TypeError('Expected unsigned UMP words');
  if (words.length !== WORD_COUNTS[words[0] >>> 28]) throw new TypeError('UMP length does not match message type');
  return words;
}
function isSysEx(words) { return [3, 5].includes(words[0] >>> 28); }
module.exports = { validateUMP, isSysEx, PROTOCOL, DEFAULT_PORT, EXTENSION_ID, LAUNCHER_NAME, QUIT_CODE };
