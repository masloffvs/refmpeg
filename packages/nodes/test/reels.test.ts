import { describe, expect, test } from 'bun:test';
import { buildAss, buildSrt, captionGroups, registry, type Transcript } from '../src/index.ts';

const word = (start: number, end: number, text: string) => ({ start, end, word: text });
const transcript: Transcript = {
  language: 'ru',
  segments: [
    { start: 0, end: 2, text: 'Раз два три. Четыре', words: [word(0, 0.4, 'Раз'), word(0.4, 0.8, 'два'), word(0.8, 1.2, 'три.'), word(1.2, 1.6, 'Четыре')] },
    { start: 62.5, end: 63.25, text: '{пять}', words: [word(62.5, 63.25, '{пять}')] },
  ],
};
const style = {
  width: 1080, height: 1920, font: 'Inter', size: 8, color: '#FFFFFF', accent: '#E1306C',
  look: 'box', position: 'bottom', words: 2, uppercase: true,
} as const;
const lines = (ass: string) => ass.split('\n').filter((line) => line.startsWith('Dialogue:'));

describe('captions', () => {
  test('a caption ends at its size, at the end of a sentence and at a pause', () => {
    expect(captionGroups(transcript, 2).map((group) => group.map((w) => w.word))).toEqual([['Раз', 'два'], ['три.'], ['Четыре'], ['{пять}']]);
  });

  test('every word of a caption gets its own moment with the accent on it', () => {
    const ass = buildAss(transcript, style);
    expect(lines(ass)).toHaveLength(5);
    // #E1306C is written backwards in ASS.
    expect(lines(ass)[0]).toStartWith('Dialogue: 0,0:00:00.00,0:00:00.40,Caption,,0,0,0,,{\\3c&H6C30E1&');
    expect(lines(ass)[0]).toContain('РАЗ{\\r}\\h\\hДВА');
    expect(lines(ass)[1]).toContain('РАЗ\\h\\h{');
  });

  test('a caption never stays into the next one', () => {
    const [, second] = lines(buildAss(transcript, style));
    expect(second!.split(',')[2]).toBe('0:00:00.80');
  });

  test('braces in speech are not read as commands', () => {
    const last = lines(buildAss(transcript, { ...style, look: 'color' })).at(-1)!;
    expect(last).toStartWith('Dialogue: 0,0:01:02.50,0:01:03.55,');
    expect(last).toContain('ПЯТЬ');
    expect(last).not.toContain('{ПЯТЬ}');
  });

  test('subtitles keep whole phrases', () => {
    expect(buildSrt(transcript)).toContain('2\n00:01:02,500 --> 00:01:03,250\n{пять}\n');
  });

  test('the new nodes are in the list', () => {
    for (const id of ['audio.voice-music', 'vision.remove-background', 'vision.track', 'reels.split', 'reels.captions', 'ai.transcribe-local', 'ai.gemini-speech']) {
      expect(registry.get(id)).toBeDefined();
    }
  });
});
