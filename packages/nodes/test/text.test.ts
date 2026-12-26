import { describe, expect, test } from 'bun:test';
import { describeCountry, fillTemplate, registry, SOCIAL_FORMATS, trimText } from '../src/index.ts';

/** Runs an inline node the way the planner does: defaults filled, no files. */
async function run(type: string, params: object = {}, inputs: object = {}): Promise<Record<string, unknown>> {
  const definition = registry.get(type)!;
  return definition.processing({ inputs, params: definition.paramsSchema.parse(params), ctx: {} as never });
}
const trim = (text: string, options: Partial<Parameters<typeof trimText>[1]> = {}) =>
  trimText(text, { unit: 'characters', from: 'start', skip: 0, limit: null, ellipsis: false, collapse: false, ...options });

describe('text', () => {
  test('trimming counts what a person would count', () => {
    expect(trim('  привет  ')).toBe('привет');
    // A family is one character, not seven.
    expect(trim('👨‍👩‍👧да', { limit: 2 })).toBe('👨‍👩‍👧д');
    expect(trim('раз два три четыре', { unit: 'words', skip: 1, limit: 2 })).toBe('два три');
    expect(trim('раз два три', { unit: 'words', from: 'end', limit: 2 })).toBe('два три');
    expect(trim('a\r\nb\nc', { unit: 'lines', skip: 1, limit: 1 })).toBe('b');
    expect(trim('a   b \n\n\n\n c', { collapse: true })).toBe('a b\n\nc');
    expect(trim('раз', { skip: 10 })).toBe('');
  });

  test('dots appear only where something was cut off', () => {
    expect(trim('раз два три', { unit: 'words', limit: 2, ellipsis: true })).toBe('раз два…');
    expect(trim('раз два', { unit: 'words', limit: 5, ellipsis: true })).toBe('раз два');
    expect(trim('раз два три', { unit: 'words', from: 'end', limit: 1, ellipsis: true })).toBe('…три');
  });

  test('a template takes values, decimals and filters, and leaves other braces alone', () => {
    expect(fillTemplate('№{1}: {2|upper}, {3:2} с — {{1}} {x}', [7, 'котики', 1.5])).toBe('№7: КОТИКИ, 1.50 с — {1} {x}');
    expect(fillTemplate('{1}', [0.1 + 0.2])).toBe('0.3');
    expect(fillTemplate('{1|trim|title}', ['  иван петров '])).toBe('Иван Петров');
    expect(() => fillTemplate('{2}', ['a'])).toThrow('Value 2');
    expect(() => fillTemplate('{1|loud}', ['a'])).toThrow('loud');
    expect(() => fillTemplate('{1|constructor}', ['a'])).toThrow('constructor');
  });

  test('parts are joined, without the empty ones', async () => {
    const inputs = { 'part.2': 2, 'part.1': 'один', 'part.3': ' ' };
    expect((await run('text.join', { separator: 'comma' }, inputs)).text).toBe('один, 2');
    expect((await run('text.join', { separator: 'custom', custom: '\\n' }, inputs)).text).toBe('один\n2');
  });

  test('replacing takes the words as they are, not as a pattern', async () => {
    const out = await run('text.replace', { find: 'a.b', replacement: '$&!' }, { text: 'A.B axb a.b' });
    expect(out.text).toBe('$&! axb $&!');
  });

  test('a part is picked from either end', async () => {
    const script = { text: 'первая\n\nвторая\nтретья' };
    expect(await run('text.split', { index: -1 }, script)).toEqual({ part: 'третья', count: 3 });
    await expect(run('text.split', { index: 4 }, script)).rejects.toThrow('всего 3');
  });

  test('case, counts and numbers', async () => {
    expect((await run('text.case', { mode: 'sentence' }, { text: 'ПРИВЕТ. КАК ДЕЛА?' })).text).toBe('Привет. Как дела?');
    expect(await run('text.info', {}, { text: 'раз два\nтри' })).toEqual({ characters: 11, words: 3, lines: 2 });
    expect((await run('text.to-number', {}, { text: ' 1 234,5 ' })).value).toBe(1234.5);
    await expect(run('text.to-number', {}, { text: 'пять' })).rejects.toThrow('не число');
  });
});

describe('logic', () => {
  test('numbers are compared the way a person would', async () => {
    expect((await run('logic.compare', { a: 0.1 + 0.2, operation: 'equal', b: 0.3 })).result).toBe(1);
    expect((await run('logic.compare', { a: 0.1 + 0.2, operation: 'greater', b: 0.3 })).result).toBe(0);
    expect((await run('logic.compare', { a: 2, operation: 'at-most', b: 2 })).result).toBe(1);
  });

  test('texts are compared with or without case', async () => {
    expect((await run('logic.compare-text', { a: ' Котики ', b: 'котики' })).result).toBe(1);
    expect((await run('logic.compare-text', { a: 'Котики', b: 'котики', ignoreCase: false })).result).toBe(0);
    expect((await run('logic.compare-text', { a: 'Котики', operation: 'contains', b: 'тик' })).result).toBe(1);
    expect((await run('logic.compare-text', { a: '  ', operation: 'empty' })).result).toBe(1);
  });

  test('conditions combine and choose', async () => {
    expect((await run('logic.boolean', { a: 1, b: 0 })).result).toBe(0);
    expect((await run('logic.boolean', { a: 1, operation: 'or', b: 0 })).result).toBe(1);
    expect((await run('logic.boolean', { a: 5, operation: 'not' })).result).toBe(0);
    expect((await run('logic.if-text', { condition: 0, then: 'да', otherwise: 'нет' })).value).toBe('нет');
    expect((await run('logic.if-number', { condition: -1, then: 7, otherwise: 3 })).value).toBe(7);
  });
});

describe('country and sizes', () => {
  test('a country comes with its name and languages in the chosen words', () => {
    expect(describeCountry('CH', 'ru')).toEqual({
      name: 'Швейцария', code: 'CH', language: 'немецкий', languages: 'немецкий, французский, итальянский', languageCode: 'de',
    });
    expect(describeCountry('JP', 'native')).toMatchObject({ name: '日本', language: '日本語' });
    expect(describeCountry('AQ', 'en')).toMatchObject({ name: 'Antarctica', language: '', languageCode: '' });
  });

  test('every country of the list has a flag drawing', async () => {
    const options = registry.get('value.country')!.params.country!.control;
    if (options.type !== 'select') throw new Error('not a list');
    expect(options.options.length).toBe(250);
    for (const { value } of options.options) {
      for (const shape of ['4x3', '1x1']) {
        const drawing = import.meta.resolve(`flag-icons/flags/${shape}/${value.toLowerCase()}.svg`);
        expect(await Bun.file(new URL(drawing)).exists()).toBe(true);
      }
    }
  });

  test('every social format has even sides and the shape it names', async () => {
    for (const [format, [, width, height, ratio]] of Object.entries(SOCIAL_FORMATS)) {
      expect([format, width % 2, height % 2]).toEqual([format, 0, 0]);
      const [a, b] = ratio.split(':').map(Number) as [number, number];
      expect(Math.abs(width / height - a / b)).toBeLessThan(0.01);
      expect(await run('value.social-size', { format })).toMatchObject({ width, height, ratio });
    }
  });
});
