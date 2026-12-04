import { mod, nearestDegree } from './theory.js';
/** Krumhansl–Kessler key profiles, tonic first. */
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
function correlation(a, b) {
    const ma = a.reduce((x, y) => x + y, 0) / a.length, mb = b.reduce((x, y) => x + y, 0) / b.length;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < a.length; i++) {
        num += (a[i] - ma) * (b[i] - mb);
        da += (a[i] - ma) ** 2;
        db += (b[i] - mb) ** 2;
    }
    return da && db ? num / Math.sqrt(da * db) : 0;
}
/** Krumhansl–Schmuckler key finding over a 12-bin pitch-class weight histogram, C first. */
export function estimateKey(weights) {
    if (weights.length !== 12 || !weights.some(w => w > 0))
        return undefined;
    let best;
    for (let root = 0; root < 12; root++) {
        const rotated = weights.map((_, i) => weights[mod(i + root, 12)]);
        for (const [mode, profile] of [['major', MAJOR_PROFILE], ['minor', MINOR_PROFILE]]) {
            const confidence = correlation(rotated, profile);
            if (!best || confidence > best.confidence)
                best = { root, mode, confidence };
        }
    }
    return best;
}
/**
 * Listens to a player: follows MIDI clock and transport messages, estimates the key from what is played,
 * and keeps recent melody notes so a played phrase can become the theme (ComposerOptions.motif).
 */
export class MidiFollower {
    hooks;
    options;
    weights = new Array(12).fill(0);
    held = new Map();
    played = [];
    notes = 0;
    last = 0;
    keyValue;
    now;
    constructor(hooks = {}, options = {}) {
        this.hooks = hooks;
        this.options = options;
        this.now = options.now ?? (() => performance.now());
    }
    get key() { return this.keyValue && { ...this.keyValue }; }
    receive(bytes) {
        const status = bytes[0];
        switch (status) {
            case 0xf8:
                this.hooks.onClock?.(1 / 24);
                return;
            case 0xfa:
                this.hooks.onStart?.();
                return;
            case 0xfb:
                this.hooks.onContinue?.();
                return;
            case 0xfc:
                this.hooks.onStop?.();
                return;
        }
        const kind = status & 0xf0, pitch = bytes[1], velocity = bytes[2] ?? 0;
        if ((kind !== 0x90 && kind !== 0x80) || !Number.isInteger(pitch) || pitch < 0 || pitch > 127)
            return;
        const now = this.now();
        if (kind === 0x90 && velocity > 0) {
            this.decay(now);
            this.weights[pitch % 12] += velocity / 127;
            this.held.set(pitch, now);
            this.played.push({ pitch, time: now });
            if (this.played.length > 64)
                this.played.shift();
            this.notes++;
            this.update();
        }
        else {
            const since = this.held.get(pitch);
            this.held.delete(pitch);
            if (since === undefined)
                return;
            this.decay(now);
            // Long notes say more about the key than passing ones.
            this.weights[pitch % 12] += Math.min(2, (now - since) / 1000);
            this.update();
        }
    }
    /**
     * The last played line as scale degrees of a key: one note per onset (the highest of a chord),
     * at most `length` notes. Undefined until two notes have been played.
     */
    motif(root, mode, length = 4) {
        const line = [];
        for (let i = this.played.length - 1; i >= 0 && line.length < length; i--) {
            const note = this.played[i], chord = this.played.filter(n => Math.abs(n.time - note.time) < 40);
            if (chord.some(n => n.pitch > note.pitch))
                continue;
            line.unshift(nearestDegree(mod(note.pitch - root, 12), mode));
            while (i > 0 && Math.abs(this.played[i - 1].time - note.time) < 40)
                i--;
        }
        return line.length >= 2 ? line : undefined;
    }
    reset() {
        this.weights.fill(0);
        this.held.clear();
        this.played = [];
        this.notes = 0;
        this.keyValue = undefined;
    }
    decay(now) {
        const halfLife = this.options.halfLifeMs ?? 8000;
        if (this.last) {
            const factor = Math.pow(.5, Math.max(0, now - this.last) / halfLife);
            for (let i = 0; i < 12; i++)
                this.weights[i] *= factor;
        }
        this.last = now;
    }
    update() {
        if (this.notes < (this.options.minNotes ?? 6))
            return;
        const estimate = estimateKey(this.weights);
        if (!estimate || estimate.confidence < (this.options.minConfidence ?? .6))
            return;
        if (this.keyValue?.root === estimate.root && this.keyValue.mode === estimate.mode) {
            this.keyValue = estimate;
            return;
        }
        this.keyValue = estimate;
        this.hooks.onKey?.({ ...estimate });
    }
}
//# sourceMappingURL=input.js.map