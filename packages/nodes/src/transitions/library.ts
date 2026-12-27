/**
 * The transitions of the library. The clips are lights on black, laid over a cut with the screen
 * blend; `hit` is the moment of the brightest frame, where the cut goes. The clips themselves lie
 * sealed in `transitions.pack`.
 */
export interface Clip {
  id: string;
  label: string;
  group: 'burn' | 'leak';
  /** Seconds from the start of the clip to the cut. */
  hit: number;
  duration: number;
}

export const CLIP_GROUPS = { burn: 'Плёночный прожог', leak: 'Засвет' } as const;

const clips = (group: Clip['group'], name: (n: number) => string, times: [hit: number, duration: number][]): Clip[] =>
  times.map(([hit, duration], i) => ({ id: name(i + 1), label: `${CLIP_GROUPS[group]} · ${i + 1}`, group, hit, duration }));

export const CLIPS: Clip[] = [
  ...clips('burn', (n) => `burn-${String(n).padStart(2, '0')}`, [
    [0.125, 0.292], [0.167, 0.334], [0.083, 0.334], [0.334, 0.542], [0.125, 0.292], [0.125, 0.584],
    [0.417, 0.709], [0.375, 0.584], [0.25, 0.667], [0.626, 0.834], [0.167, 0.5], [0.209, 0.375],
  ]),
  ...clips('leak', (n) => `leak-${n}`, [[0.667, 2.042], [0.667, 2.042], [0.667, 2.042], [0.667, 2.042], [0.667, 2.042]]),
];
