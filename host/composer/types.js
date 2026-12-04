export const FAMILIES = ['joy', 'trust', 'fear', 'surprise', 'sadness', 'disgust', 'anger', 'anticipation'];
export const ALGORITHMS = ['motif', 'markov', 'life', 'evolution', 'grammar', 'euclidean', 'torus'];
export const MODES = ['auto', 'major', 'minor', 'dorian', 'mixolydian', 'lydian', 'phrygian', 'harmonic-minor', 'locrian'];
export const PARTS = ['melody', 'bass', 'harmony', 'percussion'];
export const GENRES = [
    'pop', 'house', 'techno', 'boom-bap', 'trap', 'jazz', 'bossa', 'reggae', 'rock', 'galant', 'minimal', 'ambient', 'chiptune',
    'dnb', 'funk', 'afrobeat', 'waltz', 'synthwave', 'latin', 'garage',
];
export const GROOVES = ['auto', 'straight', 'swung', 'pocket', 'shuffled', 'halftime', 'doubletime', 'syncopated', 'polyrhythm', 'human'];
export const TUNINGS = [
    'equal', 'just', 'pythagorean', 'meantone', 'werckmeister', 'kirnberger', 'baroque', 'verdi',
    'maqam-rast', 'maqam-bayati', 'pelog', 'slendro', 'bohlen-pierce',
];
export const GENRE_MIX_MODES = ['blend', 'rhythm-swap', 'harmony-swap', 'alternate', 'split'];
export const ALGORITHM_COMBINERS = ['pipeline', 'split', 'alternate', 'blend', 'counterpoint'];
export const PERFORMANCE_CUES = ['crescendo', 'breakdown', 'bridge', 'drop', 'key-change', 'resolve'];
/**
 * Closed cadences end on the tonic; half and deceptive cadences, and open loops, ask for another phrase.
 * A modulating cadence ends on the dominant of the next phrase's key.
 */
export const CADENCES = ['authentic', 'plagal', 'arrival', 'half', 'deceptive', 'open', 'modulating'];
//# sourceMappingURL=types.js.map