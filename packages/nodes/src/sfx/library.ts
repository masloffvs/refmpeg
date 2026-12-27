/**
 * The sounds that come with the editor, in `packages/nodes/sfx`. `hit` is the second of a sound that
 * belongs on a transition, read off its waveform and spectrogram: the loudest point of a swoosh, the
 * attack of a blow, the top of a riser. `peak` is its loudest sample, in dB.
 */
export const GROUPS = {
  whoosh: 'Вжух', hit: 'Удар', riser: 'Нарастание', drop: 'Саб-дроп', glitch: 'Глитч', camera: 'Камера', desk: 'Стол и радио',
} as const;
export type Group = keyof typeof GROUPS;

export interface Sound {
  id: string;
  label: string;
  group: Group;
  hit: number;
  duration: number;
  peak: number;
}

export const SOUNDS: readonly Sound[] = [
  { id: 'deep-whoosh-1', label: 'Deep Whoosh 1', group: 'whoosh', hit: 0.5, duration: 3.156, peak: -5.2 },
  { id: 'deep-whoosh-2', label: 'Deep Whoosh 2', group: 'whoosh', hit: 0.49, duration: 3.060, peak: -3.6 },
  { id: 'deep-whoosh-3', label: 'Deep Whoosh 3', group: 'whoosh', hit: 0.74, duration: 3.180, peak: -2.0 },
  { id: 'deep-whoosh-4', label: 'Deep Whoosh 4', group: 'whoosh', hit: 0.875, duration: 4.052, peak: -0.5 },
  { id: 'fast-whoosh', label: 'Fast Whoosh', group: 'whoosh', hit: 0.215, duration: 0.800, peak: -5.6 },
  { id: 'short-whoosh-metal', label: 'Short Whoosh Metal', group: 'whoosh', hit: 0.45, duration: 1.056, peak: -20.3 },
  { id: 'simple-whoosh-1', label: 'Simple Whoosh 1', group: 'whoosh', hit: 0.115, duration: 0.467, peak: -11.0 },
  { id: 'simple-whoosh-2', label: 'Simple Whoosh 2', group: 'whoosh', hit: 0.085, duration: 0.313, peak: -8.5 },
  { id: 'whosh-2', label: 'Whoosh 2', group: 'whoosh', hit: 1.05, duration: 3.768, peak: -20.3 },
  { id: 'whoosh-3', label: 'Whoosh 3', group: 'whoosh', hit: 1.1, duration: 3.768, peak: -20.5 },
  { id: 'whoosh-short-2', label: 'Whoosh Short 2', group: 'whoosh', hit: 0.19, duration: 0.694, peak: -2.9 },
  { id: 'whoosh-standard', label: 'Whoosh Standard', group: 'whoosh', hit: 1.1, duration: 3.768, peak: -3.3 },
  { id: 'deep-hit', label: 'Deep Hit', group: 'hit', hit: 0.14, duration: 3.937, peak: -2.6 },
  { id: 'deep-hit-2', label: 'Deep Hit 2', group: 'hit', hit: 0.11, duration: 9.600, peak: -6.3 },
  { id: 'deep-hit-3', label: 'Deep Hit 3', group: 'hit', hit: 0.015, duration: 5.143, peak: -0.5 },
  { id: 'dramatic-impact', label: 'Dramatic Impact', group: 'hit', hit: 1.45, duration: 8.568, peak: -9.2 },
  { id: 'hit-1', label: 'Hit 1', group: 'hit', hit: 0.055, duration: 2.640, peak: -9.7 },
  { id: 'hit-2', label: 'Hit 2', group: 'hit', hit: 0.13, duration: 7.536, peak: -14.8 },
  { id: 'hit-3', label: 'Hit 3', group: 'hit', hit: 0.05, duration: 6.240, peak: -15.2 },
  { id: 'impact-subdrop', label: 'Impact & Subdrop', group: 'hit', hit: 0.005, duration: 16.000, peak: -3.2 },
  { id: 'riser-1', label: 'Riser 1', group: 'riser', hit: 2.88, duration: 4.056, peak: -11.8 },
  { id: 'riser-2', label: 'Riser 2', group: 'riser', hit: 3.42, duration: 3.720, peak: -0.8 },
  { id: 'riser-3', label: 'Riser 3', group: 'riser', hit: 2.05, duration: 3.240, peak: -10.5 },
  { id: 'sub-drop', label: 'Sub Drop', group: 'drop', hit: 0.03, duration: 5.590, peak: -0.6 },
  { id: 'sub-drop-2', label: 'Sub Drop 2', group: 'drop', hit: 0.1, duration: 3.692, peak: -3.3 },
  { id: 'glitch-1', label: 'Glitch 1', group: 'glitch', hit: 0.29, duration: 0.552, peak: -11.3 },
  { id: 'glitch-2', label: 'Glitch 2', group: 'glitch', hit: 0.63, duration: 1.392, peak: -3.3 },
  { id: 'glitch-bass', label: 'Glitch Bass', group: 'glitch', hit: 0.3, duration: 3.949, peak: -5.2 },
  { id: 'glitch-beat', label: 'Glitch Beat', group: 'glitch', hit: 0.005, duration: 10.000, peak: -0.6 },
  { id: 'analog-shutter', label: 'Analog Shutter', group: 'camera', hit: 0.55, duration: 9.000, peak: -6.1 },
  { id: 'camera-focus-shutter', label: 'Camera Focus & Shutter', group: 'camera', hit: 3.45, duration: 7.696, peak: -1.0 },
  { id: 'shutter-5dm4', label: 'Shutter 5Dm4', group: 'camera', hit: 0.2, duration: 0.648, peak: -10.7 },
  { id: 'shutter-zenit', label: 'Shutter Zenit', group: 'camera', hit: 0.32, duration: 2.808, peak: -14.1 },
  { id: 'vintage-flash', label: 'Vintage Flash', group: 'camera', hit: 0.62, duration: 2.803, peak: -0.5 },
  { id: 'vintage-flash-long', label: 'Vintage Flash Long', group: 'camera', hit: 2.02, duration: 36.937, peak: -8.9 },
  { id: '1-click-mouse', label: '1 Click Mouse', group: 'desk', hit: 0.04, duration: 0.311, peak: -11.2 },
  { id: 'keyboard-1', label: 'Keyboard 1', group: 'desk', hit: 1.1, duration: 14.118, peak: -10.6 },
  { id: 'mechanical-keyboard', label: 'Mechanical Keyboard', group: 'desk', hit: 1.86, duration: 92.437, peak: -0.5 },
  { id: 'mouse-clicks', label: 'Mouse Clicks', group: 'desk', hit: 1.36, duration: 11.807, peak: -24.5 },
  { id: 'radio-adjustment', label: 'Radio Adjustment', group: 'desk', hit: 3.76, duration: 4.824, peak: -10.3 },
];
