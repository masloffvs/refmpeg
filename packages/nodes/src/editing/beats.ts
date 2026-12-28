/** Where the beats of a piece of music fall: pure arithmetic on its loudness in short windows. */
import type { Level } from '../split/cuts.ts';

/** How much the sound jumps up in each window, which is what a drum or a chord does. */
export function onsets(levels: readonly Level[]): number[] {
  const loud = levels.map((level) => Math.log(level.power + 1e-6));
  return loud.map((value, i) => (i === 0 ? 0 : Math.max(0, value - loud[i - 1]!)));
}

const at = (values: readonly number[], index: number) => {
  const low = Math.floor(index);
  const share = index - low;
  return (values[low] ?? 0) * (1 - share) + (values[low + 1] ?? 0) * share;
};

export interface Beat {
  /** Seconds between two beats. */
  period: number;
  times: number[];
}

/**
 * The beats of music of an even tempo, 60 to 180 a minute. First the distance at which the jumps
 * repeat best, then the exact period and the start of a comb that sits on most of them.
 */
export function beats(levels: readonly Level[]): Beat | null {
  if (levels.length < 100) return null;
  const step = (levels.at(-1)!.at - levels[0]!.at) / (levels.length - 1);
  // Spread over the neighbours: a beat seldom falls into the middle of a window.
  const jumps = onsets(levels);
  const smooth = jumps.map((value, i) => value + 0.5 * ((jumps[i - 1] ?? 0) + (jumps[i + 1] ?? 0)));
  const mean = smooth.reduce((a, b) => a + b, 0) / smooth.length;
  if (mean <= 0) return null;
  const centred = smooth.map((value) => value - mean);

  let best = 0;
  let score = -Infinity;
  for (let lag = Math.floor(60 / 180 / step); lag <= Math.ceil(60 / 60 / step); lag++) {
    let sum = 0;
    for (let i = lag; i < centred.length; i++) sum += centred[i]! * centred[i - lag]!;
    // Music at 60 also repeats at 120: of equal answers the one near 120 a minute is meant.
    const tempo = 60 / (lag * step);
    const weighed = (sum / (centred.length - lag)) * Math.exp(-0.5 * (Math.log2(tempo / 120) / 0.9) ** 2);
    if (weighed > score) [score, best] = [weighed, lag];
  }
  if (score <= 0) return null;

  let found = { period: best, phase: 0, sum: -Infinity };
  for (let period = best - 1; period <= best + 1; period += 0.02) {
    for (let phase = 0; phase < period; phase += 0.5) {
      let sum = 0;
      let count = 0;
      for (let i = phase; i < smooth.length; i += period) {
        sum += at(smooth, i);
        count++;
      }
      if (sum / count > found.sum) found = { period, phase, sum: sum / count };
    }
  }
  const times: number[] = [];
  for (let i = found.phase; i < levels.length; i += found.period) times.push(levels[0]!.at + i * step);
  return { period: found.period * step, times };
}

/** The strongest jumps of the music: the places where a camera may lunge. */
export function accents(levels: readonly Level[], share = 0.04): number[] {
  const jumps = onsets(levels);
  const strong = [...jumps].sort((a, b) => b - a)[Math.floor(jumps.length * share)] ?? Infinity;
  return levels.flatMap((level, i) => (jumps[i]! > 0.3 && jumps[i]! >= strong && jumps[i]! >= (jumps[i - 1] ?? 0) && jumps[i]! >= (jumps[i + 1] ?? 0) ? [level.at] : []));
}
