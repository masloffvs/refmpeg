/**
 * Hugging Face does not run a model itself: one of its inference providers does. What a model takes
 * and returns follows from its task, so the nodes of one task look alike.
 */
import { modelType, type ModelField, type ModelManifest, type ModelOutput } from './manifest.ts';

/** In the order they are preferred: the first two queue requests, so nothing paid for gets lost. */
const PROVIDER_TASKS = {
  'fal-ai': [
    'text-to-image', 'image-to-image', 'text-to-video', 'image-to-video', 'text-to-speech', 'text-to-audio',
    'automatic-speech-recognition',
  ],
  wavespeed: ['text-to-image', 'image-to-image', 'text-to-video', 'image-to-video'],
  replicate: ['text-to-image', 'image-to-image', 'text-to-video', 'text-to-speech', 'automatic-speech-recognition'],
  'hf-inference': [
    'text-to-image', 'image-to-image', 'text-to-speech', 'text-to-audio', 'automatic-speech-recognition',
    'translation', 'summarization',
  ],
} as const;
export type HubProvider = keyof typeof PROVIDER_TASKS;

/** Language models all speak the chat protocol, and the router picks who answers. */
const CHAT_TASKS = ['text-generation', 'image-text-to-text'];
export const isChatTask = (task: string) => CHAT_TASKS.includes(task);

export interface HubMapping {
  provider: string;
  providerId: string;
  status: string;
  task: string;
  adapter?: string;
  adapterWeightsPath?: string;
}

/** The Hub lists providers as an array in search results and as an object for one model. */
export function hubMappings(raw: unknown): HubMapping[] {
  if (Array.isArray(raw)) return raw as HubMapping[];
  return Object.entries((raw ?? {}) as Record<string, object>).map(([provider, entry]) => ({ provider, ...entry }) as HubMapping);
}

/** Who can run this task of this model right now; null if nobody. */
export function pickProvider(mappings: readonly HubMapping[], task: string): HubMapping | null {
  const live = mappings.filter((mapping) => mapping.status === 'live');
  if (isChatTask(task)) return live.find((mapping) => mapping.task === 'conversational') ?? null;
  for (const [provider, tasks] of Object.entries(PROVIDER_TASKS)) {
    if (!(tasks as readonly string[]).includes(task)) continue;
    const found = live.find((mapping) => mapping.provider === provider && mapping.task === task);
    if (found) return found;
  }
  return null;
}

/* ── The node of each task ───────────────────────────────────────────────── */

const field = (name: string, label: string, required = false) => ({ name, path: [name], label, required });
const media = (kind: 'image' | 'audio', label: string, required = true): ModelField => ({
  ...field(kind, label, required), type: 'media', accepts: [kind],
});
const text = (name: string, label: string, required = false): ModelField => ({
  ...field(name, label, required), type: 'text', multiline: true,
});
const number = (name: string, label: string, integer = true): ModelField => ({
  ...field(name, label), type: 'number', integer, min: 0,
});
/** Whatever else the provider of the model understands. */
const extra: ModelField = {
  ...field('extra', 'Extra parameters'), type: 'json', shape: 'object',
  description: 'Параметры конкретной модели или провайдера, добавляются в запрос как есть',
};
const prompt = text('prompt', 'Prompt', true);
const negative = text('negative_prompt', 'Negative prompt');
const seed = number('seed', 'Seed');
const sampling = [number('num_inference_steps', 'Steps'), number('guidance_scale', 'Guidance', false), seed];

const out = (name: string, label: string, kind: ModelOutput['kind']): ModelOutput => ({ name, path: [name], label, kind });
const image = [out('image', 'Image', 'image')];
const video = [out('video', 'Video', 'video')];
const audio = [out('audio', 'Audio', 'audio')];
const answer = [out('text', 'Text', 'string')];
const chat = [number('max_tokens', 'Max tokens'), number('temperature', 'Temperature', false), extra];

const TASKS: Record<string, { fields: ModelField[]; outputs: ModelOutput[] }> = {
  'text-to-image': { fields: [prompt, negative, number('width', 'Width'), number('height', 'Height'), ...sampling, extra], outputs: image },
  'image-to-image': { fields: [media('image', 'Image'), text('prompt', 'Prompt'), negative, ...sampling, extra], outputs: image },
  'text-to-video': { fields: [prompt, negative, number('num_frames', 'Frames'), seed, extra], outputs: video },
  'image-to-video': { fields: [media('image', 'Image'), text('prompt', 'Prompt'), negative, seed, extra], outputs: video },
  'text-to-speech': { fields: [text('text', 'Text', true), extra], outputs: audio },
  'text-to-audio': { fields: [prompt, extra], outputs: audio },
  'automatic-speech-recognition': {
    fields: [media('audio', 'Audio'), extra],
    outputs: [...answer, out('chunks', 'Timestamps (JSON)', 'string')],
  },
  'text-generation': { fields: [prompt, text('system', 'System'), ...chat], outputs: answer },
  'image-text-to-text': { fields: [media('image', 'Image', false), prompt, text('system', 'System'), ...chat], outputs: answer },
  translation: { fields: [text('text', 'Text', true), extra], outputs: answer },
  summarization: { fields: [text('text', 'Text', true), extra], outputs: answer },
};
export const isHubTask = (task: string) => task in TASKS;

/** For Hugging Face the `version` of a manifest is the task. */
export function huggingFaceModel(model: string, task: string): ModelManifest {
  const { fields, outputs } = TASKS[task]!;
  return {
    type: modelType('huggingface', model),
    provider: 'huggingface',
    model,
    version: task,
    title: model.split('/').at(-1)!,
    description: task,
    fields,
    outputs,
  };
}
