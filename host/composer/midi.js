import { validateEvents } from './composer.js';
import { clamp } from './theory.js';
import { TUNING_PROFILES } from './tuning.js';
/** No clock extension is assumed: call only when the local scheduler says a message is due. */
export const audioBusOutput = (peer) => ({ label: 'AudioBus', send: bytes => peer.sendMidi(bytes) });
/** Web MIDI schedules timestamped messages itself, so the transport can send them ahead of time. */
export const webMidiOutput = (output) => ({
    label: output.name ?? 'MIDI output',
    timestamps: true,
    send: (bytes, timestamp) => timestamp === undefined ? output.send([...bytes]) : output.send([...bytes], timestamp),
    clear: () => output.clear?.(),
});
function variableLength(value) {
    const result = [value & 127];
    while ((value = Math.floor(value / 128)) > 0)
        result.unshift((value & 127) | 128);
    return result;
}
const be = (n, bytes) => Array.from({ length: bytes }, (_, i) => (n >>> (8 * (bytes - 1 - i))) & 255);
const metaText = (type, text) => {
    const bytes = [...new TextEncoder().encode(text)];
    return [255, type, ...variableLength(bytes.length), ...bytes];
};
/**
 * Format-0 Standard MIDI File, 480 PPQ, explicit note-offs, section/chord markers, program changes and a
 * fixed export tempo. Notes ringing past the score's end are cut at the end. By default notes carry the
 * genre's timing feel; pass { feel: false } for a quantised file.
 */
export function scoreToMidi(score, { feel = true } = {}) {
    validateEvents(score.events);
    if (!Number.isFinite(score.options.tempo) || score.options.tempo < 30 || score.options.tempo > 240)
        throw new RangeError('Invalid export tempo');
    if (!Number.isFinite(score.length) || score.length <= 0 || score.length * 480 > 0x0fffffff || score.events.some(e => e.start >= score.length))
        throw new RangeError('Invalid export score length');
    const entries = [];
    const tempo = Math.round(60_000_000 / score.options.tempo);
    entries.push({ tick: 0, order: -3, data: metaText(3, `AudioBus Composer — ${score.options.genre} · ${score.options.emotion} (${score.options.algorithm})`) }, { tick: 0, order: -2, data: [255, 81, 3, ...be(tempo, 3)] }, { tick: 0, order: -1, data: [255, 88, 4, 4, 2, 24, 8] });
    if (score.options.tuning && score.options.tuning !== 'equal') {
        entries.push({ tick: 0, order: -1, data: metaText(1, `Tuning: ${TUNING_PROFILES[score.options.tuning].label}`) });
    }
    // Embed section and chord markers as standard MIDI meta events for DAWs.
    for (const phrase of score.phrases) {
        entries.push({ tick: Math.round(phrase.start * 480), order: -1, data: metaText(6, `${phrase.section} (${phrase.mode})`) });
        for (const bytes of phrase.setup ?? [])
            entries.push({ tick: Math.round(phrase.start * 480), order: -1, data: [...bytes] });
        for (const bar of phrase.bars) {
            entries.push({ tick: Math.round(bar.start * 480), order: -1, data: metaText(1, bar.roman ? `${bar.chord} (${bar.roman})` : bar.chord) });
        }
    }
    // Retrigger policy matches live transport. Superseded gates never release a newer note.
    const addresses = new Map();
    const performed = feel ? score.events.map(e => e.timing ? { ...e, start: clamp(e.start + e.timing, 0, score.length - 1 / 480) } : e) : score.events;
    for (const event of performed) {
        const key = `${event.channel}:${event.pitch}`;
        const list = addresses.get(key) ?? [];
        list.push(event);
        addresses.set(key, list);
    }
    for (const list of addresses.values()) {
        list.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
        for (let i = 0; i < list.length; i++) {
            const e = list[i], channel = e.channel - 1;
            const end = Math.min(e.start + e.duration, list[i + 1]?.start ?? Infinity, score.length);
            // Simultaneous collisions choose the last event, matching the sorted live queue.
            if (end <= e.start)
                continue;
            entries.push({ tick: Math.round(e.start * 480), order: 1, data: [144 | channel, e.pitch, Math.max(1, Math.round(e.velocity * 127))] });
            entries.push({ tick: Math.max(Math.round(e.start * 480) + 1, Math.round(end * 480)), order: 0, data: [128 | channel, e.pitch, 0] });
        }
    }
    entries.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const track = [];
    let previous = 0;
    for (const entry of entries) {
        track.push(...variableLength(entry.tick - previous), ...entry.data);
        previous = entry.tick;
    }
    const endTick = Math.max(previous, Math.round(score.length * 480));
    track.push(...variableLength(endTick - previous), 255, 47, 0);
    return new Uint8Array([77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 1, 224, 77, 84, 114, 107, ...be(track.length, 4), ...track]);
}
//# sourceMappingURL=midi.js.map