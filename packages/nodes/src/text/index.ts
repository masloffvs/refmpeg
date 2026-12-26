import { defineNode, inList, NodeError, Param, Port } from '@remppeg/node-sdk';

/** Long enough for a transcript; the default of a text param is for titles. */
const MAX = 20_000;

const SEPARATORS = { newline: '\n', space: ' ', comma: ', ', semicolon: '; ', none: '' } as const;

/** `\n` and `\t` typed into a one-line field mean a new line and a tab. */
const typed = (text: string) => text.replaceAll('\\n', '\n').replaceAll('\\t', '\t');

/** A number as a person would write it: without the noise of binary fractions. */
export const shown = (value: number | string) =>
  typeof value === 'number' ? String(Number(value.toPrecision(12))) : value;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** Where every character, word or line begins and ends, so that what is kept stays as it was. */
function pieces(text: string, unit: 'characters' | 'words' | 'lines'): [number, number][] {
  if (unit === 'characters') {
    return [...graphemes.segment(text)].map(({ index, segment }) => [index, index + segment.length]);
  }
  const pattern = unit === 'words' ? /\S+/g : /[^\r\n]*(\r?\n|$)/g;
  return [...text.matchAll(pattern)]
    .filter((match) => match[0] !== '')
    .map((match) => [match.index, match.index + match[0].replace(/\r?\n$/, '').length]);
}

export interface TrimOptions {
  unit: 'characters' | 'words' | 'lines';
  from: 'start' | 'end';
  skip: number;
  limit: number | null;
  ellipsis: boolean;
  collapse: boolean;
}

export function trimText(source: string, { unit, from, skip, limit, ellipsis, collapse }: TrimOptions): string {
  let text = source.trim();
  if (collapse) text = text.replace(/[^\S\r\n]+/g, ' ').replace(/ ?(\r?\n) ?/g, '$1').replace(/(\r?\n){3,}/g, '\n\n');
  const all = pieces(text, unit);
  const count = limit ?? all.length;
  const first = from === 'start' ? skip : Math.max(0, all.length - skip - count);
  const last = from === 'start' ? Math.min(all.length, skip + count) : all.length - skip;
  if (last <= first) return '';
  const kept = text.slice(all[first]![0], all[last - 1]![1]).trim();
  // Three dots only where the limit cut something off.
  if (!ellipsis || limit === null || kept === '') return kept;
  if (from === 'start') return last < all.length ? `${kept}…` : kept;
  return first > 0 ? `…${kept}` : kept;
}

export const TrimTextNode = defineNode({
  id: 'text.trim',
  runtime: 'inline',
  meta: {
    title: 'Trim Text',
    category: 'text',
    icon: 'material-symbols:content-cut-rounded',
    description: 'Обрезает пробелы по краям и оставляет нужное число символов, слов или строк',
  },
  inputs: { text: Port.string({ label: 'Text' }) },
  outputs: { text: Port.string({ label: 'Result' }) },
  params: {
    unit: Param.select({
      label: 'Count in',
      default: 'characters',
      options: [
        { value: 'characters', label: 'Characters' },
        { value: 'words', label: 'Words' },
        { value: 'lines', label: 'Lines' },
      ],
    }),
    from: Param.select({
      label: 'From',
      default: 'start',
      options: [
        { value: 'start', label: 'Start' },
        { value: 'end', label: 'End' },
      ],
    }),
    skip: Param.number({ label: 'Skip', default: 0, min: 0, integer: true, slider: false, connectable: true }),
    limit: Param.optionalNumber({ label: 'Keep (empty = all)', min: 0, integer: true, connectable: true }),
    ellipsis: Param.boolean({ label: 'Add … when cut', default: false }),
    collapse: Param.boolean({ label: 'Collapse spaces', default: false }),
  },
  processing: ({ inputs, params }) => ({ text: trimText(inputs.text, params) }),
});

export const JoinTextNode = defineNode({
  id: 'text.join',
  runtime: 'inline',
  meta: {
    title: 'Join Text',
    category: 'text',
    icon: 'material-symbols:join-rounded',
    description: 'Склеивает несколько текстов и чисел в одну строку',
  },
  inputs: Port.list('string', 'part', { label: 'Part', accepts: ['number'], max: 16, min: 1 }),
  outputs: { text: Port.string({ label: 'Result' }) },
  params: {
    separator: Param.select({
      label: 'Separator',
      default: 'space',
      options: [
        { value: 'space', label: 'Space' },
        { value: 'newline', label: 'New line' },
        { value: 'comma', label: 'Comma' },
        { value: 'semicolon', label: 'Semicolon' },
        { value: 'none', label: 'Nothing' },
        { value: 'custom', label: 'Custom' },
      ],
    }),
    custom: Param.text({ label: 'Custom separator', default: ' — ', placeholder: '\\n — новая строка' }),
    skipEmpty: Param.boolean({ label: 'Skip empty', default: true }),
  },
  processing({ inputs, params: { separator, custom, skipEmpty } }) {
    const parts = inList<string | number>(inputs as Record<string, string | number | undefined>, 'part').map(shown);
    const glue = separator === 'custom' ? typed(custom) : SEPARATORS[separator];
    return { text: (skipEmpty ? parts.filter((part) => part.trim() !== '') : parts).join(glue) };
  },
});

const capitalise = (word: string) => word.charAt(0).toLocaleUpperCase() + word.slice(1).toLocaleLowerCase();
const CASES = {
  upper: (text: string) => text.toLocaleUpperCase(),
  lower: (text: string) => text.toLocaleLowerCase(),
  title: (text: string) => text.replace(/\p{L}[\p{L}\p{N}'’]*/gu, capitalise),
  sentence: (text: string) =>
    text.toLocaleLowerCase().replace(/(^|[.!?…]\s+)(\p{L})/gu, (_, before: string, letter: string) => before + letter.toLocaleUpperCase()),
  trim: (text: string) => text.trim(),
} as const;

/**
 * `{1}` is the first value, `{1:2}` a number with two decimals, `{1|upper}` in capitals; filters
 * chain. `{{` and `}}` are braces themselves; anything else in braces stays as typed.
 */
export function fillTemplate(template: string, values: (number | string | undefined)[]): string {
  return template.replace(/\{\{|\}\}|\{(\d+)(?::(\d))?((?:\|[a-z]+)*)\}/g, (match, index?: string, digits?: string, filters?: string) => {
    if (match === '{{') return '{';
    if (match === '}}') return '}';
    const value = values[Number(index) - 1];
    if (value === undefined) throw new NodeError(`В шаблоне есть ${match}, а вход Value ${index} не подключён`);
    let text = digits !== undefined && typeof value === 'number' ? value.toFixed(Number(digits)) : shown(value);
    for (const name of filters!.split('|').slice(1)) {
      if (!Object.hasOwn(CASES, name)) throw new NodeError(`Неизвестный фильтр «${name}». Есть: ${Object.keys(CASES).join(', ')}`);
      text = CASES[name as keyof typeof CASES](text);
    }
    return text;
  });
}

const VALUES = 12;

export const TemplateNode = defineNode({
  id: 'text.template',
  runtime: 'inline',
  meta: {
    title: 'Text Template',
    category: 'text',
    icon: 'material-symbols:data-object-rounded',
    description: 'Подставляет значения в шаблон: {1}, {2:1} — с одним знаком после запятой, {1|upper} — заглавными',
  },
  inputs: Port.list('string', 'value', { label: 'Value', accepts: ['number'], max: VALUES }),
  outputs: { text: Port.string({ label: 'Result' }) },
  params: {
    template: Param.text({
      label: 'Template', default: '{1}', multiline: true, maxLength: MAX, connectable: true,
      placeholder: 'Выпуск №{1}: {2|upper}',
      description: '{1}…{12} — значения со входов. Фильтры: upper, lower, title, sentence, trim. {{ — сама скобка',
    }),
  },
  processing({ inputs, params }) {
    const linked = inputs as Record<string, string | number | undefined>;
    const values = Array.from({ length: VALUES }, (_, i) => linked[`value.${i + 1}`]);
    return { text: fillTemplate(params.template, values) };
  },
});

export const ReplaceTextNode = defineNode({
  id: 'text.replace',
  runtime: 'inline',
  meta: {
    title: 'Replace Text',
    category: 'text',
    icon: 'material-symbols:find-replace-rounded',
    description: 'Находит и заменяет слова или фразы',
  },
  inputs: { text: Port.string({ label: 'Text' }) },
  outputs: { text: Port.string({ label: 'Result' }) },
  params: {
    find: Param.text({ label: 'Find', default: '', connectable: true }),
    replacement: Param.text({ label: 'Replace with', default: '', connectable: true }),
    ignoreCase: Param.boolean({ label: 'Ignore case', default: true }),
  },
  processing({ inputs, params: { find, replacement, ignoreCase } }) {
    if (find === '') return { text: inputs.text };
    // The words are looked for as they are: a pattern of the person's own could hang the server.
    const pattern = new RegExp(typed(find).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), ignoreCase ? 'giu' : 'gu');
    return { text: inputs.text.replace(pattern, () => typed(replacement)) };
  },
});

export const SplitTextNode = defineNode({
  id: 'text.split',
  runtime: 'inline',
  meta: {
    title: 'Pick Part',
    category: 'text',
    icon: 'material-symbols:splitscreen-rounded',
    description: 'Делит текст на части и берёт нужную: строку сценария, слово, пункт списка',
  },
  inputs: { text: Port.string({ label: 'Text' }) },
  outputs: { part: Port.string({ label: 'Part' }), count: Port.number({ label: 'Count' }) },
  params: {
    separator: Param.select({
      label: 'Split by',
      default: 'newline',
      options: [
        { value: 'newline', label: 'Lines' },
        { value: 'space', label: 'Words' },
        { value: 'comma', label: 'Commas' },
        { value: 'semicolon', label: 'Semicolons' },
        { value: 'custom', label: 'Custom' },
      ],
    }),
    custom: Param.text({ label: 'Custom separator', default: '|' }),
    index: Param.number({
      label: 'Part number', default: 1, integer: true, slider: false, connectable: true,
      description: '1 — первая, −1 — последняя',
    }),
  },
  processing({ inputs, params: { separator, custom, index } }) {
    const by = separator === 'newline' ? /\r?\n/ : separator === 'space' ? /\s+/
      : separator === 'comma' ? ',' : separator === 'semicolon' ? ';' : typed(custom);
    if (by === '') throw new NodeError('Задайте разделитель');
    const parts = inputs.text.split(by).map((part) => part.trim()).filter((part) => part !== '');
    const part = parts[index < 0 ? parts.length + index : index - 1];
    if (part === undefined) throw new NodeError(`Части №${index} нет: всего ${parts.length}`);
    return { part, count: parts.length };
  },
});

export const ChangeCaseNode = defineNode({
  id: 'text.case',
  runtime: 'inline',
  meta: {
    title: 'Change Case',
    category: 'text',
    icon: 'material-symbols:match-case-rounded',
    description: 'ЗАГЛАВНЫЕ, строчные, Каждое Слово или как в предложении',
  },
  inputs: { text: Port.string({ label: 'Text' }) },
  outputs: { text: Port.string({ label: 'Result' }) },
  params: {
    mode: Param.select({
      label: 'Case',
      default: 'upper',
      options: [
        { value: 'upper', label: 'UPPERCASE' },
        { value: 'lower', label: 'lowercase' },
        { value: 'title', label: 'Title Case' },
        { value: 'sentence', label: 'Sentence case' },
      ],
    }),
  },
  processing: ({ inputs, params }) => ({ text: CASES[params.mode](inputs.text) }),
});

export const TextInfoNode = defineNode({
  id: 'text.info',
  runtime: 'inline',
  meta: {
    title: 'Text Info',
    category: 'text',
    icon: 'material-symbols:info-outline-rounded',
    description: 'Сколько в тексте символов, слов и строк',
  },
  inputs: { text: Port.string({ label: 'Text' }) },
  outputs: {
    characters: Port.number({ label: 'Characters' }),
    words: Port.number({ label: 'Words' }),
    lines: Port.number({ label: 'Lines' }),
  },
  params: {},
  processing: ({ inputs: { text } }) => ({
    characters: pieces(text, 'characters').length,
    words: pieces(text, 'words').length,
    lines: text === '' ? 0 : text.split(/\r?\n/).length,
  }),
});

export const TextToNumberNode = defineNode({
  id: 'text.to-number',
  runtime: 'inline',
  meta: {
    title: 'Text to Number',
    category: 'text',
    icon: 'material-symbols:numbers-rounded',
    description: 'Читает число из строки, запятую понимает тоже',
  },
  inputs: { text: Port.string({ label: 'Text' }) },
  outputs: { value: Port.number({ label: 'Number' }) },
  params: {},
  processing({ inputs: { text } }) {
    const plain = text.replace(/\s/g, '').replace(',', '.').replace('−', '-');
    const value = Number(plain);
    if (plain === '' || !Number.isFinite(value)) throw new NodeError(`Это не число: «${text.slice(0, 60)}»`);
    return { value };
  },
});
