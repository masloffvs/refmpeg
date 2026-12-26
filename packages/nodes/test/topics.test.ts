import { describe, expect, test } from 'bun:test';
import { sourcePorts, visibleOutputs } from '@remppeg/node-sdk';
import { gather, instruction, readTopics, segments, TopicSplitterNode } from '../src/ai/topic-splitter.ts';

const all = segments('Цена десять рублей. Везём в понедельник!\nЦена может вырасти. Доставка бесплатная.');

describe('topic splitter', () => {
  test('a text is cut into sentences and lines, separators kept', () => {
    expect(all.map((s) => s.text)).toEqual(['Цена десять рублей.', 'Везём в понедельник!', 'Цена может вырасти.', 'Доставка бесплатная.']);
    expect(all.map((s) => s.gap)).toEqual([' ', '\n', ' ', '']);
    expect(segments('3.5 кг\n\n- один пункт').map((s) => s.text)).toEqual(['3.5 кг', '- один пункт']);
    expect(segments('  ')).toEqual([]);
  });

  test('a very long sentence is cut at its commas as well', () => {
    const long = `${'раз два три, '.repeat(30)}конец.`;
    expect(segments(long).length).toBe(31);
    expect(gather(segments(long), Array(31).fill(1), 1)).toBe(long);
  });

  test('lines of a topic are gathered from the whole text', () => {
    expect(gather(all, [1, 2, 1, 2], 1)).toBe('Цена десять рублей.\n\nЦена может вырасти.');
    expect(gather(all, [1, 1, 2, 2], 1)).toBe('Цена десять рублей. Везём в понедельник!');
    expect(gather(all, [1, 1, 1, 1], 2)).toBe('');
  });

  test('the answer of the model loses nothing and doubles nothing', () => {
    const answer = (ranges: number[][]) => `Вот ответ:\n\`\`\`json\n${JSON.stringify({ titles: ['a', 'b'], ranges })}\n\`\`\``;
    expect(readTopics(answer([[1, 1, 1], [2, 3, 2], [4, 4, 1]]), 2, 4).topics).toEqual([1, 2, 2, 1]);
    expect(() => readTopics(answer([[1, 3, 1]]), 2, 4)).toThrow('пропустила строки: 4');
    expect(() => readTopics(answer([[1, 3, 1], [3, 4, 2]]), 2, 4)).toThrow('в две темы');
    expect(() => readTopics(answer([[1, 4, 3]]), 2, 4)).toThrow('которых нет');
    expect(() => readTopics(answer([[1, 9, 1]]), 2, 4)).toThrow('которых нет');
    expect(() => readTopics('не знаю', 2, 4)).toThrow('не в том формате');
  });

  test('named topics are told to the model, the others are left to it', () => {
    expect(instruction(3, ['Цена'])).toContain('1. Цена\n2. another subject');
    expect(instruction(3, [])).toContain('exactly 3 topics');
  });

  test('as many outputs as topics, and no more names than that', () => {
    const shown = visibleOutputs(sourcePorts(TopicSplitterNode), [], [], { topics: 2 }).map((port) => port.name);
    expect(shown).toEqual(['topic.1', 'topic.2', 'title.1', 'title.2']);
    expect(TopicSplitterNode.validate({ ...TopicSplitterNode.defaults, names: 'a\nb\nc', topics: 2 })).toContain('Тем написано 3');
    expect(TopicSplitterNode.validate({ ...TopicSplitterNode.defaults, names: 'a\n\nb\n', topics: 2 })).toBeNull();
  });
});
