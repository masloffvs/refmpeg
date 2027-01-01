/**
 * ApiPass resells models of many makers behind one task API. A model is described by the form of its
 * playground, or by a JSON Schema; its task says what comes back.
 */
import { modelType, type ModelField, type ModelManifest, type ModelOutput } from './manifest.ts';
import { readModel, type Schema } from './schema.ts';

export interface ApipassFormField {
  name: string;
  type: string;
  description?: string;
  required?: boolean;
  defaultValue?: unknown;
  options?: { value: unknown }[];
  fileType?: string;
  maxFiles?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  /** The field is only shown, and only needed, next to some value of another one. */
  ui_rule?: unknown;
}

/** `GET /v1/models/types/{name}` */
export interface ApipassInfo {
  name: string;
  display_name?: string;
  brand?: string;
  task_type?: string;
  description?: string;
  input_schema?: Schema;
  playground_config?: { inputForm?: { fields?: ApipassFormField[] } };
}

/** Posting to social networks is not what a video editor should do by itself. */
export const isApipassTask = (task: string) => task !== 'social-media-api';
export const isApipassChat = (task: string) => task === 'text-to-text';

/* ── Inputs ──────────────────────────────────────────────────────────────── */

/** For somebody who calls the API by hand, or set by this program itself. */
const HIDDEN = new Set([
  'callBackUrl', 'webhook_url', 'stream', 'tools', 'tool_choice', 'response_format', 'channel', 'channel_type',
]);
const EXAMPLES: Record<string, string> = { image: 'x.png', video: 'x.mp4', audio: 'x.mp3' };
/** Fields that take a list, whatever the form says about how many. */
const PLURAL = /(_urls|Urls|UrlList|^images)$/;

function property(field: ApipassFormField, known: Schema | undefined): Schema {
  const about = field.description ? { description: field.description } : {};
  const fallback = field.defaultValue ?? known?.default;
  switch (field.type) {
    case 'file':
    case 'image': {
      // Documents, not something a node gives out.
      if (field.fileType === 'file') return { type: known?.type ?? 'array', ...about };
      const example = EXAMPLES[field.fileType ?? (field.type === 'image' ? 'image' : '')];
      const item: Schema = { type: 'string', format: 'uri', ...(example ? { examples: [`https://x/${example}`] } : {}) };
      const many = known?.type ? known.type === 'array' : (field.maxFiles ?? 1) > 1 || PLURAL.test(field.name);
      if (!many) return { ...item, ...about };
      const max = field.maxFiles ?? known?.maxItems;
      return { type: 'array', items: item, ...(max ? { maxItems: max } : {}), ...about };
    }
    case 'select':
    case 'radio': {
      const values = (field.options ?? []).map((option) => option.value).filter((value) => value !== '' && value != null);
      const type = typeof values[0] === 'number' ? 'number' : typeof values[0] === 'boolean' ? 'boolean' : 'string';
      return { type, enum: values, ...(values.includes(fallback) ? { default: fallback } : {}), ...about };
    }
    case 'switch':
    case 'checkbox':
      return { type: 'boolean', ...(typeof fallback === 'boolean' ? { default: fallback } : {}), ...about };
    case 'slider':
    case 'number': {
      const value = typeof fallback === 'number' ? fallback : undefined;
      const integer = known?.type
        ? known.type === 'integer'
        : [field.min, field.max, field.step, value].every((part) => part === undefined || Number.isInteger(part));
      return {
        type: integer ? 'integer' : 'number',
        ...(field.min !== undefined ? { minimum: field.min } : {}),
        ...(field.max !== undefined ? { maximum: field.max } : {}),
        ...(value !== undefined ? { default: value } : {}),
        ...about,
      };
    }
    case 'json':
    case 'dialogue':
      // Their default is a demo, so it only shows what to write.
      return { type: known?.type ?? 'array', ...(field.defaultValue ? { examples: [field.defaultValue] } : {}), ...about };
    default: {
      // `textarea`, `text`, `input`: the schema knows better if the text is in fact something else.
      if (known?.type && known.type !== 'string') return { ...known, ...about };
      // A list of objects typed into a text box.
      if (/^\s*\[\s*\{/.test(field.placeholder ?? '')) return { type: 'array', examples: [field.placeholder], ...about };
      const prose = field.type === 'textarea' || field.required;
      return {
        type: 'string',
        ...(/^(image|video|audio|images)$/.test(field.name) ? { format: 'uri' } : {}),
        ...(field.maxLength ? { maxLength: field.maxLength } : {}),
        // A ready prompt in a new node would be paid for by mistake.
        ...(!prose && typeof field.defaultValue === 'string' ? { default: field.defaultValue } : {}),
        ...about,
      };
    }
  }
}

function inputSchema(info: ApipassInfo): { schema: Schema; fromForm: boolean } | null {
  const form = info.playground_config?.inputForm?.fields?.filter((field) => !HIDDEN.has(field.name)) ?? [];
  const known = info.input_schema?.properties ?? {};
  if (form.length > 0) {
    return {
      fromForm: true,
      schema: {
        type: 'object',
        properties: Object.fromEntries(form.map((field) => [field.name, property(field, known[field.name])])),
        required: form.filter((field) => field.required && !field.ui_rule).map((field) => field.name),
      },
    };
  }
  const properties = Object.fromEntries(Object.entries(known).filter(([name]) => !HIDDEN.has(name)));
  if (Object.keys(properties).length === 0) return null;
  return { fromForm: false, schema: { type: 'object', properties, required: info.input_schema?.required ?? [] } };
}

/** The address of a song on a website is not a file to upload. */
const asPage = (read: ModelField): ModelField =>
  read.type === 'media' && /suno\.com\//.test(read.description ?? '')
    ? { name: read.name, path: read.path, label: read.label, description: read.description!, required: read.required, type: 'text', multiline: false }
    : read;

const field = (name: string, label: string, required = false) => ({ name, path: [name], label, required });
/** Whatever the form of the model does not offer. */
const extra: ModelField = {
  ...field('extra', 'Extra parameters'), path: ['$extra'], type: 'json', shape: 'object',
  description: 'Параметры модели, которых нет среди полей ноды, добавляются в запрос как есть',
};
const channel: ModelField = {
  ...field('channel', 'Channel'), path: ['$channel'], type: 'select',
  options: ['auto', 'starter', 'regular', 'official'], default: 'auto',
  description: 'Каким путём ApiPass выполнит задачу: от этого зависят цена и надёжность',
};
export const CHAT_FIELDS: ModelField[] = [
  { ...field('image', 'Image'), type: 'media', accepts: ['image'] },
  { ...field('prompt', 'Prompt', true), type: 'text', multiline: true },
  { ...field('system', 'System'), type: 'text', multiline: true },
  { ...field('max_tokens', 'Max tokens'), type: 'number', integer: true, min: 0 },
  { ...field('temperature', 'Temperature'), type: 'number', integer: false, min: 0 },
  extra,
];

/* ── Outputs ─────────────────────────────────────────────────────────────── */

const out = (name: string, label: string, kind: ModelOutput['kind'], more: Partial<ModelOutput> = {}): ModelOutput => ({
  name, path: [name], label, kind, ...more,
});
const text = () => out('text', 'Text', 'string');
const file = () => out('file', 'File', 'string', { link: true });
const data = () => out('data', 'Data', 'string');

/** Later tasks of these (upscale, extend, separate vocals) are asked for by the id of the first one. */
const CHAINED = /^(suno|ai-music-api|google\/veo|grok-imagine|midjourney)\b|^runway$/;

function outputsOf({ name, task_type: task = '' }: ApipassInfo, fields: ModelField[]): ModelOutput[] {
  const has = (pattern: RegExp) => fields.some((input) => pattern.test(input.name));
  const chained = CHAINED.test(name) ? [out('task_id', 'Task ID', 'string')] : [];
  const action = name.split('/').at(-1)!;
  const images = () => {
    const max = /layer-decomposition/.test(name) ? 8 : /^midjourney\//.test(name) || has(/^(n|max_images|num_images)$/) ? 4 : 0;
    return out('image', 'Image', 'image', max ? { max } : {});
  };

  if (isApipassChat(task) || task === 'speech-to-text' || action === 'describe') return [text(), ...chained];
  if (task === 'text-to-music') {
    const songs = /^(suno|ai-music-api)\//.test(name);
    const made =
      action === 'mp4' ? [out('video', 'Video', 'video')]
        : /lyrics|persona|boost-style|midi|^voice-/.test(action) ? [text()]
          : [out('audio', 'Audio', 'audio', songs ? { max: 2 } : {})];
    return [...made, ...chained, ...(songs ? [data()] : [])];
  }
  if (/-to-image$|^image-editing$/.test(task)) return [images(), ...chained];
  if (task.endsWith('-to-video')) {
    const frame = has(/^return_last_frame$/) ? [{ ...out('last_frame', 'Last frame', 'image'), path: ['image'] }] : [];
    return [out('video', 'Video', 'video'), ...frame, ...chained];
  }
  if (task === 'text-to-speech') return [out('audio', 'Audio', 'audio')];
  if (task === 'image-to-3d' || task === 'mesh-to-texture') return [file()];
  if (task === 'audio-to-audio') return [out('audio', 'Audio', 'audio', { max: 2 }), file(), data()];
  return [file(), text(), data()];
}

/** For ApiPass the `version` of a manifest is the task. Null if nothing says what the model takes. */
export function apipassModel(info: ApipassInfo): ModelManifest | null {
  const task = info.task_type ?? '';
  let fields: ModelField[];
  if (isApipassChat(task)) fields = CHAT_FIELDS;
  else {
    const input = inputSchema(info);
    if (!input) return null;
    const read = readModel({
      provider: 'apipass', model: info.name, version: task, title: '', description: '', about: '',
      input: input.schema, output: { type: 'string' }, schemas: {},
    }).fields;
    fields = [...read.map(asPage), ...(input.fromForm ? [extra] : []), channel];
  }
  const description = info.description?.replace(/\s+/g, ' ').trim() ?? '';
  return {
    type: modelType('apipass', info.name),
    provider: 'apipass',
    model: info.name,
    version: task,
    title: info.display_name || info.name,
    description: description.length > 280 ? `${description.slice(0, 279).trimEnd()}…` : description,
    fields,
    outputs: outputsOf(info, fields),
  };
}

/* ── What came back ──────────────────────────────────────────────────────── */

type Kind = 'image' | 'video' | 'audio' | 'file';
const EXTENSIONS: [Kind, RegExp][] = [
  ['image', /\.(png|jpe?g|webp|bmp|gif|avif)$/i],
  ['video', /\.(mp4|webm|mov|mkv|m4v)$/i],
  ['audio', /\.(mp3|wav|m4a|aac|flac|ogg|opus)$/i],
];

/** Every address in the answer, with the name it was found under. */
function addresses(value: unknown, name = ''): [url: string, name: string][] {
  if (typeof value === 'string') return /^https?:\/\//.test(value) ? [[value, name]] : [];
  if (Array.isArray(value)) return value.flatMap((item) => addresses(item, name));
  if (typeof value !== 'object' || value === null) return [];
  // Songs also carry addresses of their source and of a stream of the same thing.
  return Object.entries(value).flatMap(([key, inner]) => (/stream|source|origin/i.test(key) ? [] : addresses(inner, key)));
}

const parsed = (raw: unknown): any => {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

/** Sorts the `resultJson` of a task into what nodes look for: files by kind, text and the rest. */
export function apipassResult(raw: unknown, task: string): Record<string, unknown> {
  const value = parsed(raw);
  const listed = addresses(value?.resultUrls);
  const usual: Kind = task.endsWith('-to-video') ? 'video' : /-to-image$|^image-editing$/.test(task) ? 'image'
    : /music|speech|audio/.test(task) ? 'audio' : 'file';
  const files: Record<Kind, string[]> = { image: [], video: [], audio: [], file: [] };
  for (const [url, name] of listed.length > 0 ? listed : addresses(value)) {
    const path = URL.parse(url)?.pathname ?? '';
    const known = EXTENSIONS.find(([, extension]) => extension.test(path))?.[0];
    const hinted = (['audio', 'video', 'image'] as const).find((kind) => name.toLowerCase().includes(kind));
    files[known ?? (/\.[a-z0-9]{2,5}$/i.test(path) ? 'file' : (hinted ?? usual))].push(url);
  }

  const said = [value?.text, value?.resultObject?.text, value?.data?.lyrics, value?.data?.text, value?.validateInfo, value?.data?.personaId]
    .find((part) => part !== undefined && part !== null && part !== '');
  const whole = value === undefined || value === null ? undefined : typeof value === 'string' ? value : JSON.stringify(value);
  const nothing = Object.values(files).every((list) => list.length === 0);
  const words = said ?? (nothing ? (value?.data ?? value ?? undefined) : undefined);
  return {
    ...(files.image.length > 0 ? { image: files.image } : {}),
    ...(files.video.length > 0 ? { video: files.video } : {}),
    ...(files.audio.length > 0 ? { audio: files.audio } : {}),
    ...(files.file.length > 0 ? { file: files.file[0] } : {}),
    ...(words === undefined ? {} : { text: typeof words === 'string' ? words : JSON.stringify(words) }),
    ...(whole === undefined ? {} : { data: whole }),
  };
}
