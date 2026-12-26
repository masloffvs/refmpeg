/** Conditions. There is no separate kind for yes and no: they are the numbers 1 and 0. */
import { defineNode, Param, Port } from '@remppeg/node-sdk';

const MAX = 20_000;
const yes = (truth: boolean) => ({ result: truth ? 1 : 0 });
const result = { result: Port.number({ label: 'Result (1/0)' }) };
const number = (label: string, value = 0) => Param.number({ label, default: value, connectable: true });
const text = (label: string) => Param.text({ label, default: '', maxLength: MAX, connectable: true });
const condition = Param.number({
  label: 'Condition', default: 1, connectable: true, description: '0 — нет, любое другое число — да',
});

/** 0.1 + 0.2 equals 0.3 for the person who asks. */
const equal = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

export const CompareNumbersNode = defineNode({
  id: 'logic.compare',
  runtime: 'inline',
  meta: {
    title: 'Compare Numbers',
    category: 'logic',
    icon: 'material-symbols:compare-arrows-rounded',
    description: 'Равно, больше, меньше: отвечает 1 или 0',
  },
  inputs: {},
  outputs: result,
  params: {
    a: number('A'),
    operation: Param.select({
      label: 'Operation',
      default: 'greater',
      options: [
        { value: 'equal', label: 'A = B' },
        { value: 'different', label: 'A ≠ B' },
        { value: 'greater', label: 'A > B' },
        { value: 'at-least', label: 'A ≥ B' },
        { value: 'less', label: 'A < B' },
        { value: 'at-most', label: 'A ≤ B' },
      ],
    }),
    b: number('B'),
  },
  processing({ params: { a, b, operation } }) {
    const same = equal(a, b);
    return yes({
      equal: same,
      different: !same,
      greater: !same && a > b,
      'at-least': same || a > b,
      less: !same && a < b,
      'at-most': same || a < b,
    }[operation]);
  },
});

export const CompareTextNode = defineNode({
  id: 'logic.compare-text',
  runtime: 'inline',
  meta: {
    title: 'Compare Text',
    category: 'logic',
    icon: 'material-symbols:spellcheck-rounded',
    description: 'Совпадает, содержит, начинается, пусто: отвечает 1 или 0',
  },
  inputs: {},
  outputs: result,
  params: {
    a: text('A'),
    operation: Param.select({
      label: 'Operation',
      default: 'equal',
      options: [
        { value: 'equal', label: 'A is B' },
        { value: 'different', label: 'A is not B' },
        { value: 'contains', label: 'A contains B' },
        { value: 'lacks', label: 'A does not contain B' },
        { value: 'starts', label: 'A starts with B' },
        { value: 'ends', label: 'A ends with B' },
        { value: 'empty', label: 'A is empty' },
        { value: 'filled', label: 'A is not empty' },
      ],
    }),
    b: text('B'),
    ignoreCase: Param.boolean({ label: 'Ignore case and edge spaces', default: true }),
  },
  processing({ params: { a, b, operation, ignoreCase } }) {
    const fold = (value: string) => (ignoreCase ? value.trim().toLocaleLowerCase() : value);
    const [x, y] = [fold(a), fold(b)];
    return yes({
      equal: x === y,
      different: x !== y,
      contains: x.includes(y),
      lacks: !x.includes(y),
      starts: x.startsWith(y),
      ends: x.endsWith(y),
      empty: x === '',
      filled: x !== '',
    }[operation]);
  },
});

export const BooleanNode = defineNode({
  id: 'logic.boolean',
  runtime: 'inline',
  meta: {
    title: 'And / Or / Not',
    category: 'logic',
    icon: 'material-symbols:join-inner-rounded',
    description: 'Объединяет условия; всё, что не 0, считается «да»',
  },
  inputs: {},
  outputs: result,
  params: {
    a: number('A'),
    operation: Param.select({
      label: 'Operation',
      default: 'and',
      options: [
        { value: 'and', label: 'A and B' },
        { value: 'or', label: 'A or B' },
        { value: 'xor', label: 'Only one of them' },
        { value: 'not', label: 'Not A' },
      ],
    }),
    b: number('B'),
  },
  processing({ params: { a, b, operation } }) {
    const [x, y] = [a !== 0, b !== 0];
    return yes({ and: x && y, or: x || y, xor: x !== y, not: !x }[operation]);
  },
});

export const IfNumberNode = defineNode({
  id: 'logic.if-number',
  runtime: 'inline',
  meta: {
    title: 'If: Number',
    category: 'logic',
    icon: 'material-symbols:alt-route-rounded',
    description: 'Отдаёт одно число, если условие выполнено, и другое, если нет',
  },
  inputs: {},
  outputs: { value: Port.number({ label: 'Result' }) },
  params: { condition, then: number('Then', 1), otherwise: number('Else') },
  processing: ({ params }) => ({ value: params.condition !== 0 ? params.then : params.otherwise }),
});

export const IfTextNode = defineNode({
  id: 'logic.if-text',
  runtime: 'inline',
  meta: {
    title: 'If: Text',
    category: 'logic',
    icon: 'material-symbols:alt-route-rounded',
    description: 'Отдаёт один текст, если условие выполнено, и другой, если нет',
  },
  inputs: {},
  outputs: { value: Port.string({ label: 'Result' }) },
  params: { condition, then: text('Then'), otherwise: text('Else') },
  processing: ({ params }) => ({ value: params.condition !== 0 ? params.then : params.otherwise }),
});
