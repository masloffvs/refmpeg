/** Which sentences of a speech matter most, judged without a neural network. */
import type { Level } from '../split/cuts.ts';
import type { Sentence } from '../split/cuts.ts';

const MARKS = /важн|главн|запомни|внимани|секрет|никогда|всегда|ошибк|нельзя|самое|именно|бесплатн|important|never|always|secret|mistake|remember|listen|the point|the key/i;

/** How loud a sentence is said, dB. */
function loudnessOf(levels: readonly Level[], { start, end }: Sentence): number {
  const inside = levels.filter((level) => level.at >= start && level.at <= end);
  return 10 * Math.log10(inside.reduce((sum, level) => sum + level.power, 0) / Math.max(1, inside.length) + 1e-12);
}

/**
 * Sentences that stand out: said louder than usual, with an exclamation, a number or a word that
 * announces a point. Returns their places in the list, the strongest first; nothing when nothing
 * stands out.
 */
export function standOut(sentences: readonly Sentence[], levels: readonly Level[]): number[] {
  const loud = sentences.map((sentence) => loudnessOf(levels, sentence));
  const usual = [...loud].sort((a, b) => a - b)[Math.floor(loud.length / 2)] ?? 0;
  return sentences
    .map((sentence, i) => ({
      i,
      score: (sentences.length > 1 ? Math.max(0, loud[i]! - usual) / 3 : 0)
        + (sentence.text.includes('!') ? 1 : 0) + (/\d/.test(sentence.text) ? 0.7 : 0) + (MARKS.test(sentence.text) ? 1.2 : 0),
    }))
    .filter(({ score }) => score >= 1)
    .sort((a, b) => b.score - a.score)
    .map(({ i }) => i);
}
