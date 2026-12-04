import { FAMILIES } from './types.js';
import { clamp, EMOTIONS, mod } from './theory.js';
/** Maps continuous 0–1 intensity to its 1–3 Plutchik ring tier. */
export function intensityTier(intensity) {
    return clamp(Math.ceil(intensity * 3), 1, 3);
}
/** Human-readable Plutchik label for an emotion family and intensity. */
export function emotionLabel(emotion, intensity) {
    return EMOTIONS[emotion].labels[intensityTier(intensity) - 1];
}
/**
 * Shortest step-by-step path across Plutchik's Wheel of Emotions from `from` to `to`.
 * Each step moves at most one petal around the wheel and at most one intensity ring inward/outward,
 * ensuring one transitional bar per step so emotional shifts never jump-scare the listener.
 */
export function plutchikPath(from, to) {
    const fromIdx = FAMILIES.indexOf(from.emotion);
    const toIdx = FAMILIES.indexOf(to.emotion);
    const fromTier = intensityTier(from.intensity);
    const toTier = intensityTier(to.intensity);
    const cw = mod(toIdx - fromIdx, FAMILIES.length);
    const ccw = mod(fromIdx - toIdx, FAMILIES.length);
    const angularDist = Math.min(cw, ccw);
    const angularDir = angularDist === 0 ? 0 : cw <= ccw ? 1 : -1;
    const radialDelta = toTier - fromTier;
    const radialDist = Math.abs(radialDelta);
    const radialDir = Math.sign(radialDelta);
    const totalSteps = Math.max(angularDist, radialDist);
    if (totalSteps === 0) {
        if (Math.abs(to.intensity - from.intensity) > 0.05) {
            return [{
                    emotion: to.emotion,
                    intensity: to.intensity,
                    tier: toTier,
                    label: emotionLabel(to.emotion, to.intensity),
                    arrival: true,
                }];
        }
        return [];
    }
    const steps = [];
    let curIdx = fromIdx;
    let curTier = fromTier;
    for (let s = 1; s <= totalSteps; s++) {
        if (s <= angularDist)
            curIdx = mod(curIdx + angularDir, FAMILIES.length);
        if (s <= radialDist)
            curTier = clamp(curTier + radialDir, 1, 3);
        const arrival = s === totalSteps;
        const emotion = FAMILIES[curIdx];
        const intensity = arrival ? to.intensity : curTier / 3;
        const tier = arrival ? toTier : curTier;
        steps.push({
            emotion,
            intensity,
            tier,
            label: EMOTIONS[emotion].labels[tier - 1],
            arrival,
        });
    }
    return steps;
}
/**
 * Tracks the current sounding emotion on Plutchik's wheel and queues one bar per step
 * whenever a new target emotion is selected, preventing abrupt emotional jumps.
 */
export class EmotionFollower {
    currentPoint;
    targetPoint;
    queue = [];
    activePath = [];
    constructor(initial = { emotion: 'joy', intensity: 2 / 3 }) {
        this.currentPoint = { ...initial };
        this.targetPoint = { ...initial };
    }
    get current() { return { ...this.currentPoint }; }
    get target() { return { ...this.targetPoint }; }
    /** Steps remaining in the active Plutchik transition queue. */
    get remaining() { return this.queue.map(s => ({ ...s })); }
    /** Full path computed by the most recent `guideTo` call (for UI visualisation). */
    get path() { return this.activePath.map(s => ({ ...s })); }
    get transitioning() { return this.queue.length > 0; }
    /** Guide toward a new target emotion from the current sounding position on the Plutchik wheel. */
    guideTo(target) {
        this.targetPoint = { ...target };
        this.queue = plutchikPath(this.currentPoint, this.targetPoint);
        this.activePath = [...this.queue];
        return this.remaining;
    }
    /**
     * Consume up to `bars` steps from the queue (one bar per Plutchik step).
     * Advances `current` to the last consumed step.
     */
    takeForBars(bars) {
        const taken = this.queue.splice(0, Math.max(0, Math.floor(bars)));
        if (taken.length) {
            const last = taken[taken.length - 1];
            this.currentPoint = { emotion: last.emotion, intensity: last.intensity };
        }
        return taken;
    }
    /** Advance a single bar along the queued Plutchik path. */
    stepBar() {
        const next = this.queue.shift();
        if (next) {
            this.currentPoint = { emotion: next.emotion, intensity: next.intensity };
            return next;
        }
        const tier = intensityTier(this.currentPoint.intensity);
        return {
            emotion: this.currentPoint.emotion,
            intensity: this.currentPoint.intensity,
            tier,
            label: EMOTIONS[this.currentPoint.emotion].labels[tier - 1],
            arrival: true,
        };
    }
    /** Update the current sounding position (e.g. when redirecting mid-phrase from a specific bar). */
    setCurrent(point) {
        this.currentPoint = { ...point };
    }
    /** Reset directly to an initial emotion with no pending transition. */
    reset(point) {
        this.currentPoint = { ...point };
        this.targetPoint = { ...point };
        this.queue = [];
        this.activePath = [];
    }
}
//# sourceMappingURL=emotion-follower.js.map