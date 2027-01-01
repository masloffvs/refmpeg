import { defineNode, NodeError, Param, Port, type ModelCall, type PortDef, type ProcessingContext } from '@remppeg/node-sdk';
import { z } from 'zod';

const MAX_TOPICS = 10;
/** A segment longer than this is split at its commas too, so that two subjects are not glued together. */
const LONG = 300;

type Service = 'gemini' | 'huggingface' | 'apipass' | 'tooken' | 'fal' | 'replicate';

/** Who can be asked, with the model used when none is named. */
const SERVICES: Record<Service, { label: string; model: string }> = {
  gemini: { label: 'Gemini', model: 'gemini-helium' },
  huggingface: { label: 'Hugging Face', model: 'meta-llama/Llama-3.3-70B-Instruct' },
  apipass: { label: 'ApiPass', model: 'claude-haiku-5-5' },
  tooken: { label: 'Tooken', model: 'claude-haiku-5-5' },
  fal: { label: 'fal.ai', model: 'google/gemini-3.8-flash' },
  replicate: { label: 'Replicate', model: 'meta/meta-llama-3-70b-instruct' },
};
/** Room for the answer, for the models that have to be told. */
const ANSWER_TOKENS = 8000;

/** A sentence or a line, with what separated it from the next one. */
export interface Segment {
  text: string;
  gap: string;
}

export function segments(text: string): Segment[] {
  // Capturing keeps the separators: text, gap, text, gap, …
  const pieces = text.trim().split(/(\s*\n\s*|(?<=[.!?…]["»”)\]]{0,3})[^\S\n]+)/);
  const result: Segment[] = [];
  for (let i = 0; i < pieces.length; i += 2) {
    const parts = pieces[i]!.length > LONG ? pieces[i]!.split(/(?<=[,;:])( +)/) : [pieces[i]!];
    for (let j = 0; j < parts.length; j += 2) result.push({ text: parts[j]!, gap: parts[j + 1] ?? pieces[i + 1] ?? '' });
  }
  return result.filter((segment) => segment.text !== '');
}

export function instruction(count: number, names: string[]): string {
  const subjects = names.length
    ? [
        `Sort the numbered lines of a text into exactly ${count} topics:`,
        ...Array.from({ length: count }, (_, i) => `${i + 1}. ${names[i] ?? 'another subject of the text, name it yourself'}`),
        'A topic the text says nothing about stays without lines.',
      ]
    : [
        `Find the main subjects of a text of numbered lines and sort the lines into exactly ${count} topics, numbered in the order they first appear. Every topic has at least one line.`,
      ];
  return [
    ...subjects,
    'Every line belongs to exactly one topic. A topic may take lines from different places of the text.',
    'Answer with JSON alone: {"titles":["<short title of topic 1, in the language of the text>", …],"ranges":[[<first line>,<last line>,<topic number>], …]}',
    'The ranges cover every line once. Do not repeat or rewrite the text.',
  ].join('\n');
}

const answerSchema = z.object({
  titles: z.array(z.string()).default([]),
  ranges: z.array(z.tuple([z.number().int(), z.number().int(), z.number().int()])).min(1),
});

const AGAIN = 'Нажмите «Перерендерить» или возьмите модель посильнее';

/** Which topic each line went to. Nothing is guessed: a lost or doubled line is an error. */
export function readTopics(answer: string, count: number, lines: number): { titles: string[]; topics: number[] } {
  let parsed;
  try {
    parsed = answerSchema.parse(JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)));
  } catch {
    throw new NodeError(`Модель ответила не в том формате. ${AGAIN}`);
  }
  const topics = new Array<number>(lines).fill(0);
  for (const [from, to, topic] of parsed.ranges) {
    if (from < 1 || to > lines || from > to || topic < 1 || topic > count) {
      throw new NodeError(`Модель назвала строки или тему, которых нет. ${AGAIN}`);
    }
    for (let line = from; line <= to; line++) {
      if (topics[line - 1]! !== 0 && topics[line - 1] !== topic) throw new NodeError(`Модель отдала строку ${line} в две темы. ${AGAIN}`);
      topics[line - 1] = topic;
    }
  }
  const lost = topics.flatMap((topic, i) => (topic === 0 ? [i + 1] : []));
  if (lost.length > 0) throw new NodeError(`Модель пропустила строки: ${lost.slice(0, 5).join(', ')}. ${AGAIN}`);
  return { titles: parsed.titles, topics };
}

/** The lines of one topic put back together; what stood together keeps its own separators. */
export function gather(all: Segment[], topics: number[], topic: number): string {
  let result = '';
  let previous = -1;
  all.forEach((segment, i) => {
    if (topics[i] !== topic) return;
    if (previous >= 0) result += previous === i - 1 ? all[previous]!.gap : '\n\n';
    result += segment.text;
    previous = i;
  });
  return result;
}

const namesOf = (names: string) => names.split('\n').map((line) => line.trim()).filter(Boolean);

/** Every provider takes the question in its own shape. */
function request(service: Service, model: string, system: string, text: string): Omit<ModelCall, 'accountId'> {
  const both = `${system}\n\nThe text:\n${text}`;
  switch (service) {
    case 'gemini':
      return { provider: service, model, input: { system_instruction: system, input: [{ type: 'text', text }] } };
    case 'huggingface':
    case 'apipass':
    case 'tooken':
      return {
        provider: service, model,
        version: service === 'huggingface' ? 'text-generation' : 'text-to-text',
        input: { system, prompt: text, max_tokens: ANSWER_TOKENS },
      };
    case 'fal':
      // One endpoint runs any of the language models behind it.
      return { provider: service, model: 'openrouter/router', input: { model, system_prompt: system, prompt: text, max_tokens: ANSWER_TOKENS } };
    case 'replicate':
      // Not every model there knows a system prompt, every one knows a prompt.
      return { provider: service, model, input: { prompt: both, max_tokens: ANSWER_TOKENS } };
  }
}

/** The words of the answer, wherever the provider put them. */
function saidBy(service: Service, answer: unknown): string {
  // Replicate streams its words as a list of pieces.
  if (service === 'replicate') return Array.isArray(answer) ? answer.join('') : String(answer ?? '');
  const { text, output } = (answer ?? {}) as { text?: unknown; output?: unknown };
  return String((service === 'fal' ? output : text) ?? '');
}

/** What both splitters are told: the subjects and who sorts by them. */
export const topicParams = {
  names: Param.text({
    label: 'Topic names, one per line (empty = found by the model)',
    default: '',
    multiline: true,
    placeholder: 'Цена\nДоставка\nОтзывы',
  }),
  topics: Param.number({ label: 'Topics', default: 3, min: 2, max: MAX_TOPICS, integer: true, slider: false }),
  service: Param.select({
    label: 'Service',
    default: 'gemini',
    options: (Object.keys(SERVICES) as Service[]).map((value) => ({ value, label: SERVICES[value].label })),
  }),
  account: Param.account({ provider: { from: 'service' } }),
  model: Param.text({ label: 'Model (empty = the usual one of the service)', default: '' }),
};

export function tooManyNames(names: string, topics: number): string | null {
  const count = namesOf(names).length;
  return count > topics ? `Тем написано ${count}, а выходов ${topics}: увеличьте «Topics»` : null;
}

/** Asks the model which topic each line belongs to. */
export async function askTopics(
  ctx: ProcessingContext,
  params: { names: string; topics: number; service: string; account: unknown; model: string },
  lines: string[],
): Promise<{ titles: string[]; topics: number[] }> {
  const names = namesOf(params.names);
  if (names.length === 0 && lines.length < params.topics) {
    throw new NodeError(`Фраз всего: ${lines.length}, на ${params.topics} тем не разложить`);
  }
  // A draft asks nobody: the lines are dealt out in even runs, in their order.
  if (ctx.draft) {
    return {
      titles: Array.from({ length: params.topics }, (_, i) => names[i] ?? `DRAFT RENDER ${i + 1}`),
      topics: lines.map((_, i) => Math.floor((i * params.topics) / lines.length) + 1),
    };
  }
  const service = params.service as Service;
  const answer = await ctx.callModel({
    ...request(service, params.model.trim() || SERVICES[service].model, instruction(params.topics, names), lines.map((line, i) => `${i + 1} ${line}`).join('\n')),
    accountId: params.account as string,
  });
  const { titles, topics } = readTopics(saidBy(service, answer), params.topics, lines.length);
  if (names.length === 0 && new Set(topics).size < params.topics) {
    throw new NodeError(`Модель нашла меньше тем, чем ${params.topics}. Уменьшите «Topics» или нажмите «Перерендерить»`);
  }
  return { titles: Array.from({ length: params.topics }, (_, i) => names[i] ?? titles[i] ?? ''), topics };
}

export const TopicSplitterNode = defineNode({
  id: 'ai.topic-splitter',
  runtime: 'remote',
  draftsItself: true,
  meta: {
    title: 'Topic Splitter',
    category: 'ai',
    icon: 'material-symbols:account-tree-outline-rounded',
    description: 'Раскладывает текст по темам: нейросеть решает, что куда, сам текст не переписывается',
  },
  inputs: { text: Port.string({ label: 'Text' }) },
  outputs: {
    ...(Port.list('string', 'topic', { label: 'Topic', max: MAX_TOPICS, countedBy: 'topics' }) as Record<string, PortDef<'string'>>),
    ...(Port.list('string', 'title', { label: 'Title', max: MAX_TOPICS, countedBy: 'topics' }) as Record<string, PortDef<'string'>>),
  },
  params: topicParams,
  validate: (params) => tooManyNames(params.names, params.topics),
  async processing({ inputs, params, ctx }) {
    const all = segments(inputs.text);
    if (all.length === 0) throw new NodeError('Текст пустой');
    const { titles, topics } = await askTopics(ctx, params, all.map((segment) => segment.text));

    const result: Record<string, string> = {};
    for (let topic = 1; topic <= params.topics; topic++) {
      result[`topic.${topic}`] = gather(all, topics, topic);
      result[`title.${topic}`] = titles[topic - 1]!;
    }
    return result;
  },
});
