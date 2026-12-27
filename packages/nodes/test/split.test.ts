import { describe, expect, test } from 'bun:test';
import { sourcePorts, visibleOutputs } from '@remppeg/node-sdk';
import { changes, onFrames, parseLevels, quietest, sentences, silenceCuts, stretches, type Level } from '../src/split/cuts.ts';
import { readParts, SplitSilenceNode, VideoTopicSplitterNode } from '../src/split/index.ts';

/** Loud all the way, quiet where told. Windows of 50 ms. */
const sound = (seconds: number, quiet: [from: number, to: number][]): Level[] =>
  Array.from({ length: seconds * 20 }, (_, i) => {
    const at = i / 20;
    return { at, power: quiet.some(([from, to]) => at >= from && at < to) ? 0 : 0.1 };
  });

describe('splitting', () => {
  test('reads loudness, silence included', () => {
    const text = 'frame:0 pts:0 pts_time:0\nlavfi.astats.Overall.RMS_level=-20\nframe:1 pts:400 pts_time:0.05\nlavfi.astats.Overall.RMS_level=-inf\n';
    expect(parseLevels(text)).toEqual([{ at: 0, power: 0.01 }, { at: 0.05, power: 0 }]);
  });

  test('cuts in the pauses near the even points', () => {
    const [first, second] = silenceCuts(sound(30, [[8.5, 9.5], [21, 22]]), 30, 3, 30);
    expect(first).toBeGreaterThanOrEqual(8.5);
    expect(first).toBeLessThan(9.5);
    expect(second).toBeGreaterThanOrEqual(21);
    expect(second).toBeLessThan(22);
  });

  test('a pause too far from the even point is left alone', () => {
    // All the silence is at the start: without a limit both cuts would land there.
    const cuts = silenceCuts(sound(30, [[0.5, 3]]), 30, 3, 30);
    expect(cuts).toEqual([10, 20]);
  });

  test('a short dip inside a word is not a pause', () => {
    expect(quietest(sound(10, [[4, 4.05], [6, 6.5]]), 0, 10, 4)).toBeGreaterThanOrEqual(6);
  });

  test('cuts fall on frames and keep their order', () => {
    expect(onFrames([1.01, 1.02], 10, 10)).toEqual([1, 1.1]);
    expect(onFrames([9.99, 10], 10, 10)).toEqual([9.8, 9.9]);
  });

  test('a comma ends a phrase only with a breath after it', () => {
    const word = (text: string, start: number) => ({ word: text, start, end: start + 0.3 });
    const words = [word('коты,', 0), word('что', 0.3), word('спят,', 0.7), word('ракеты', 1.3)];
    const transcript = { language: 'ru', segments: [{ start: 0, end: 2, text: '', words }] };
    expect(sentences(transcript).map((s) => s.text)).toEqual(['коты, что спят,', 'ракеты']);
  });

  test('sentences end at a full stop or a long pause', () => {
    const word = (text: string, start: number) => ({ word: text, start, end: start + 0.3 });
    const transcript = { language: 'ru', segments: [{ start: 0, end: 9, text: '', words: [word('Раз.', 0), word('два', 0.4), word('три', 0.8), word('четыре', 3)] }] };
    expect(sentences(transcript).map((s) => s.text)).toEqual(['Раз.', 'два три', 'четыре']);
  });

  test('the answer of the model is checked before anything is cut', () => {
    const answer = (...parts: number[]) => '```json\n' + JSON.stringify({ parts: parts.map((last) => ({ last, title: 't' })) }) + '\n```';
    expect(readParts(answer(2, 5), 2, 6).map((p) => p.last)).toEqual([2, 6]);
    expect(() => readParts(answer(2), 2, 6)).toThrow('а нужно 2');
    expect(() => readParts(answer(4, 3, 6), 3, 6)).toThrow('перепутал');
    expect(() => readParts('не знаю', 2, 6)).toThrow('не в том формате');
  });

  test('the node shows as many parts as asked, before anything is rendered', () => {
    const ports = sourcePorts(SplitSilenceNode);
    const names = (parts: number, linked: string[] = []) => visibleOutputs(ports, linked, [], { parts }).map((p) => p.name);
    expect(names(3)).toEqual(['part.1', 'part.2', 'part.3', 'cuts']);
    // A link to a part that is no longer asked for stays visible, so that it can be removed.
    expect(names(2, ['out:part.5'])).toEqual(['part.1', 'part.2', 'part.5', 'cuts']);
  });
});

describe('video topic splitter', () => {
  test('the video is cut where the subject changes, and each topic keeps all its stretches', () => {
    const topics = [1, 1, 2, 1, 3, 3];
    expect(changes(topics)).toEqual([2, 3, 4]);
    expect([...stretches(topics, [4, 6, 8], 12)]).toEqual([[1, [[0, 4], [6, 8]]], [2, [[4, 6]]], [3, [[8, 12]]]]);
    expect([...stretches([2, 2], [], 5)]).toEqual([[2, [[0, 5]]]]);
  });

  test('a video and a title for every topic', () => {
    const shown = visibleOutputs(sourcePorts(VideoTopicSplitterNode), [], [], { topics: 2 }).map((port) => `${port.name}:${port.kind}`);
    expect(shown).toEqual(['topic.1:video', 'topic.2:video', 'title.1:string', 'title.2:string']);
    expect(VideoTopicSplitterNode.validate({ ...VideoTopicSplitterNode.defaults, names: 'a\nb\nc', topics: 2 })).toContain('Тем написано 3');
  });
});
