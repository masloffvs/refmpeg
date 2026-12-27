/**
 * Places for a sound to be in. The echo of each is a synthetic impulse response, noise that dies
 * away plus a few early reflections, which ffmpeg convolves with the sound.
 */
export interface Space {
  /** Seconds in which the echo falls by 60 dB. */
  rt60: number;
  /** Seconds before the dense echo starts. */
  predelay: number;
  /** Early reflections: milliseconds, then how loud on the left and on the right. */
  early: readonly (readonly [number, number, number])[];
  /** Walls swallow what is above this. */
  damping: number;
  /** How loud the echo is next to the sound, dB. */
  wet: number;
}

export const SPACES = {
  booth: { rt60: 0.18, predelay: 0.002, early: [[3, 0.5, 0.35], [7, 0.3, 0.4]], damping: 7000, wet: -17 },
  room: { rt60: 0.45, predelay: 0.008, early: [[11, 0.5, 0.3], [17, 0.25, 0.45], [29, 0.3, 0.2]], damping: 8000, wet: -13 },
  hall: { rt60: 1.9, predelay: 0.025, early: [[23, 0.5, 0.3], [41, 0.3, 0.45], [67, 0.35, 0.25]], damping: 6500, wet: -9 },
  church: { rt60: 4, predelay: 0.04, early: [[37, 0.45, 0.3], [73, 0.3, 0.4]], damping: 5000, wet: -7 },
  forest: { rt60: 1.1, predelay: 0.05, early: [[57, 0.4, 0.15], [113, 0.1, 0.35], [181, 0.2, 0.1]], damping: 3500, wet: -18 },
} as const satisfies Record<string, Space>;

const RATE = 48000;
/** The dense tail next to the early reflections. */
const TAIL = 0.06;

/** Chains that make the stereo impulse response of a place, as `[label]`. */
export function impulse(space: Space, label: string): string[] {
  const length = Number((space.predelay + space.rt60).toFixed(3));
  const ear = (side: 0 | 1) => {
    const early = space.early.map(([ms, ...gains]) => `+${gains[side]}*eq(n,${Math.round((ms * RATE) / 1000)})`).join('');
    // A seed of its own for each ear, so that the echo is wide and the same on every run.
    return `anoisesrc=r=${RATE}:d=${length}:c=white:a=1:seed=${side === 0 ? 11 : 23},` +
      `aeval=exprs='val(0)*${TAIL}*exp(-6.908*t/${space.rt60})*gte(t,${space.predelay})${early}':c=same,aformat=sample_fmts=fltp:channel_layouts=mono[${label}${side}]`;
  };
  return [ear(0), ear(1), `[${label}0][${label}1]amerge=inputs=2,lowpass=f=${space.damping},aformat=sample_fmts=fltp:channel_layouts=stereo[${label}]`];
}

/** From stereo `[from]` to the echo alone, `[to]`, `gain` dB louder than it came. */
export const reverb = (space: Space, from: string, to: string, gain: number): string[] => [
  ...impulse(space, `${to}ir`),
  `[${from}][${to}ir]afir=irnorm=2,volume=${gain.toFixed(1)}dB[${to}]`,
];
