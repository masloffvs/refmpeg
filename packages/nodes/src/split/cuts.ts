/** Where to cut a video: pure arithmetic on loudness and sentences. */
import type { Transcript } from '../reels/ass.ts';

/** Loudness of a short window of sound, as energy (not decibels, so that it can be averaged). */
export interface Level {
  at: number;
  power: number;
}

/** Reads what `ametadata=print` wrote about each window of `astats`. */
export function parseLevels(text: string): Level[] {
  const levels: Level[] = [];
  let at = 0;
  for (const line of text.split('\n')) {
    const time = /pts_time:(-?[\d.]+)/.exec(line);
    if (time) at = Number(time[1]);
    const level = /RMS_level=(.+)/.exec(line);
    // Complete silence is written as `-inf`.
    if (level) levels.push({ at, power: level[1]!.includes('inf') ? 0 : 10 ** (Number(level[1]) / 10) });
  }
  return levels;
}

/**
 * The quietest moment between `from` and `to`. A moment counts as quiet when a fifth of a second
 * around it is, so that the dip inside a word is not taken for a pause. Of moments that are about
 * equally quiet, the one nearest to `ideal` wins.
 */
export function quietest(levels: readonly Level[], from: number, to: number, ideal: number): number {
  const around = (i: number) => {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(levels.length - 1, i + 1); j++, count++) sum += levels[j]!.power;
    return sum / count;
  };
  const candidates = levels.flatMap((level, i) => (level.at >= from && level.at <= to ? [{ at: level.at, power: around(i) }] : []));
  if (candidates.length === 0) return ideal;
  // Within 2 dB of the best, or silent for all a listener knows (below −60 dB).
  const good = Math.min(...candidates.map((c) => c.power)) * 1.6 + 1e-6;
  return candidates.filter((c) => c.power <= good).reduce((best, c) => (Math.abs(c.at - ideal) < Math.abs(best.at - ideal) ? c : best)).at;
}

/**
 * Times of the cuts that make `parts` pieces. Each is looked for near the cut into equal pieces,
 * at most `freedom` percent of a piece away from it: without that limit the quietest places could
 * all be next to each other.
 */
export function silenceCuts(levels: readonly Level[], duration: number, parts: number, freedom: number): number[] {
  const piece = duration / parts;
  const reach = (piece * freedom) / 100;
  return Array.from({ length: parts - 1 }, (_, i) => {
    const ideal = piece * (i + 1);
    return quietest(levels, ideal - reach, ideal + reach, ideal);
  });
}

export interface Sentence {
  start: number;
  end: number;
  text: string;
}

/**
 * Sentences with their times. Whisper often strings them together with commas, so a comma with a
 * breath after it ends one too, and so does a longer pause on its own.
 */
export function sentences(transcript: Transcript): Sentence[] {
  const words = transcript.segments.flatMap((segment) => segment.words);
  const found: Sentence[] = [];
  let open: typeof words = [];
  words.forEach((word, i) => {
    open.push(word);
    const next = words[i + 1];
    const pause = next ? next.start - word.end : 0;
    const stop = /[.!?…]["»)]?$/.test(word.word) || (pause >= 0.2 && /[,;:—–]$/.test(word.word)) || pause >= 0.6;
    if (next && !stop) return;
    found.push({ start: open[0]!.start, end: word.end, text: open.map((w) => w.word).join(' ') });
    open = [];
  });
  return found;
}

/** The cut after a sentence: in the quietest spot of the pause that follows it. */
export function pauseCut(levels: readonly Level[], before: Sentence, after: Sentence): number {
  const middle = (before.end + after.start) / 2;
  // Times of words are rough, so the search may step a little into them.
  return quietest(levels, Math.min(before.end - 0.05, middle), Math.max(after.start + 0.05, middle), middle);
}

/** The sentences before which the subject changes, so that the video is cut there. */
export const changes = (topics: readonly number[]): number[] => topics.flatMap((topic, i) => (i > 0 && topic !== topics[i - 1] ? [i] : []));

/**
 * The stretches of each topic, in the order of the video. `cuts` holds a time for every change of
 * subject, so together the stretches cover the video once.
 */
export function stretches(topics: readonly number[], cuts: readonly number[], duration: number): Map<number, [number, number][]> {
  const starts = [0, ...changes(topics)];
  const found = new Map<number, [number, number][]>();
  starts.forEach((sentence, i) => {
    const topic = topics[sentence]!;
    const list = found.get(topic) ?? [];
    list.push([i === 0 ? 0 : cuts[i - 1]!, cuts[i] ?? duration]);
    found.set(topic, list);
  });
  return found;
}

/** Cuts land on whole frames, and each piece keeps at least one. */
export function onFrames(cuts: readonly number[], duration: number, fps: number): number[] {
  const last = Math.max(1, Math.round(duration * fps));
  let previous = 0;
  return cuts.map((cut, i) => {
    previous = Math.min(Math.max(previous + 1, Math.round(cut * fps)), last - (cuts.length - i));
    return previous / fps;
  });
}
