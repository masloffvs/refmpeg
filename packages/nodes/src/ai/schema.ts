import type { FieldKind, MediaKind } from '@remppeg/node-sdk';
import { modelType, type CatalogProvider, type ModelField, type ModelManifest, type ModelOutput } from './manifest.ts';

/** The part of JSON Schema that fal and Replicate use. */
export interface Schema {
  type?: string | string[];
  title?: string;
  description?: string;
  default?: unknown;
  enum?: unknown[];
  const?: unknown;
  format?: string;
  examples?: unknown[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number | boolean;
  exclusiveMaximum?: number | boolean;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  nullable?: boolean;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  $ref?: string;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
  'x-order'?: number;
  'x-fal-order-properties'?: string[];
  'x-cog-array-display'?: string;
}
export type Schemas = Record<string, Schema>;

export interface ModelSource {
  provider: CatalogProvider;
  model: string;
  version: string | null;
  title: string;
  description: string;
  /** Words that say what the model does: category, tags, a longer description. */
  about: string;
  input: Schema;
  output: Schema;
  schemas: Schemas;
  /** What the model returned to somebody else, if the provider shows it. */
  exampleOutput?: unknown;
}

/** More items than this are rarely accepted, and every one is a port. */
const MAX_INPUT_FILES = 14;
const MAX_OUTPUT_FILES = 8;

/* ── Reading a schema ────────────────────────────────────────────────────── */

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const scalar = (value: unknown): value is string | number | boolean =>
  ['string', 'number', 'boolean'].includes(typeof value);

/** Follows `$ref`, merges `allOf` and picks one variant of `anyOf`, keeping the outer title and default. */
function resolve(schema: Schema, schemas: Schemas, depth = 0): Schema {
  if (depth > 8) return {};
  const { $ref, allOf, anyOf, oneOf, ...own } = schema;
  let merged: Schema = own;
  const add = (part: Schema) => {
    const outer = Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined));
    merged = { ...resolve(part, schemas, depth + 1), ...outer };
  };
  if ($ref) add(schemas[$ref.split('/').pop()!] ?? {});
  for (const part of allOf ?? []) add(part);
  const variants = (anyOf ?? oneOf ?? [])
    .map((variant) => resolve(variant, schemas, depth + 1))
    .filter((variant) => variant.type !== 'null');
  if (variants.length > 0) {
    // A closed list is the easiest to use; a file beats a nested object; anything beats free-form JSON.
    const rank = (variant: Schema) =>
      variant.enum ? 0 : variant.type === 'string' ? 1 : variant.type === 'object' ? 3 : variant.type === 'array' ? 2 : 1;
    add([...variants].sort((a, b) => rank(a) - rank(b))[0]!);
  }
  if (Array.isArray(merged.type)) merged = { ...merged, type: merged.type.find((type) => type !== 'null') ?? 'string' };
  if (merged.const !== undefined && !merged.enum) merged = { ...merged, enum: [merged.const] };
  return merged;
}

function ordered(schema: Schema): [string, Schema][] {
  const order = schema['x-fal-order-properties'] ?? [];
  const required = new Set(schema.required);
  const position = ([name, property]: [string, Schema], i: number) =>
    property['x-order'] ?? (order.includes(name) ? order.indexOf(name) : 1000 + i);
  return Object.entries(schema.properties ?? {})
    .map((entry, i) => ({ entry, at: position(entry, i) }))
    .sort((a, b) => Number(required.has(b.entry[0])) - Number(required.has(a.entry[0])) || a.at - b.at)
    .map(({ entry }) => entry);
}

/* ── What kind of file ───────────────────────────────────────────────────── */

const EXTENSIONS: Record<MediaKind, RegExp> = {
  video: /\.(mp4|webm|mov|mkv|avi|m4v|gif)$/i,
  audio: /\.(mp3|wav|ogg|flac|m4a|aac|opus)$/i,
  image: /\.(png|jpe?g|webp|bmp|tiff?|avif|heic)$/i,
};
const KINDS = ['video', 'audio', 'image'] as const;
const NAMES: Record<MediaKind, RegExp> = {
  video: /video|movie|footage|\bclip\b/,
  audio: /audio|\bvoice\b|\bspeech\b|\bsong\b|\bmusic\b|\bsound\b|\bvocals?\b|\binstrumental\b|\bspeaker\b/,
  image: /image|\bimg\b|photo|picture|portrait/,
};
/** Weaker words: they decide only when nothing says it outright. */
const HINTS: Record<MediaKind, RegExp> = {
  video: /\bmotion\b/,
  audio: /\btrack\b|\bstems?\b|\bbeat\b/,
  image: /mask|frame|\bface\b|logo|sketch|depth|\bpose\b|garment|avatar|selfie|background|style|canny|texture|thumbnail/,
};
const NOT_MEDIA =
  /lora|weight|checkpoint|\bmodel\b|webhook|callback|config|\bzip\b|\btar\b|archive|dataset|training|embedding|\bfont\b|website|\bpage\b|\blink\b|\bmesh\b|\bglb\b|\bobj\b|\bply\b|\bpdf\b|document|youtube|subtitle|\bsrt\b|\bjson\b|\bnpz\b|\bpkl\b|safetensors|\btxt\b|\bcsv\b|\bvtt\b|\bweb\b|bounding|\bboxes\b|coordinates|\bid\b/;

const words = (text: string) => text.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\-./]+/g, ' ').toLowerCase();
/** The kind named last wins: `video_mask_image` is an image, `image_to_video` a video. */
function named(text: string, table: Record<MediaKind, RegExp>): MediaKind | null {
  const found = KINDS.map((kind) => {
    const all = [...text.matchAll(new RegExp(table[kind], 'g'))];
    return { kind, at: all.at(-1)?.index ?? -1 };
  }).filter(({ at }) => at >= 0);
  return found.sort((a, b) => b.at - a.at)[0]?.kind ?? null;
}
const first = (text: string): MediaKind | null =>
  KINDS.map((kind) => ({ kind, at: text.search(NAMES[kind]) }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => a.at - b.at)[0]?.kind ?? null;

const pathOf = (url: string) => URL.parse(url)?.pathname ?? '';
const byExtension = (url: string): MediaKind | null => KINDS.find((kind) => EXTENSIONS[kind].test(pathOf(url))) ?? null;

/** Every URL inside an example. */
function urls(value: unknown): string[] {
  if (typeof value === 'string') return /^https?:\/\//.test(value) ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(urls);
  return isObject(value) ? Object.values(value).flatMap(urls) : [];
}

/* ── Inputs ──────────────────────────────────────────────────────────────── */

/** Settings that only make sense for somebody who calls the API by hand. */
const HIDDEN = new Set(['sync_mode', 'webhook_url', 'webhook']);

const tidy = (text: string | undefined) => {
  const clean = text?.replace(/\s+/g, ' ').trim();
  return clean ? (clean.length > 280 ? `${clean.slice(0, 279).trimEnd()}…` : clean) : undefined;
};
const humanize = (name: string) => {
  const text = words(name).trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
};
const labelOf = (path: string[], file: boolean) => {
  const label = humanize(path.join(' '));
  return file ? label.replace(/\s+(url|uri)s?$/i, '') || label : label;
};

/** Null when the string is just a string. */
function fileKinds(path: string[], schema: Schema): MediaKind[] | null {
  const name = words(path.join(' '));
  const examples = urls([schema.examples, schema.default]);
  const uri = schema.format === 'uri';
  const about = words(schema.description ?? '');
  const described = named(name, NAMES) !== null && /\b(url|uri)\b/.test(about) && !/prompt|size|format|quality|type/.test(name);
  if (!uri && !described && !/\b(url|uri)s?$/.test(name) && !examples.some(byExtension)) return null;
  if (NOT_MEDIA.test(name)) return null;
  // "Document URL to base the video on" is about a document.
  if (!named(name, NAMES) && /document|web ?page|website|\bpdf\b|archive/.test(about)) return null;
  const kind =
    named(name, NAMES) ?? examples.map(byExtension).find(Boolean) ?? first(about) ?? named(name, HINTS);
  // An address of something that nothing calls a picture, a video or a sound is not a file to us.
  return kind ? [kind] : uri && !NOT_MEDIA.test(about) ? [...KINDS] : null;
}

function toField(path: string[], schema: Schema, schemas: Schemas, required: boolean, optionalParent: boolean): ModelField[] {
  const base = {
    name: path.join('.'),
    path,
    label: labelOf(path, false),
    ...(tidy(schema.description) ? { description: tidy(schema.description)! } : {}),
    required: required && schema.default === undefined,
    ...(optionalParent ? { optionalParent } : {}),
  };
  const value = schema.default ?? undefined;

  if (schema.type === 'array' && schema.items) {
    const item = resolve(schema.items, schemas);
    const kinds =
      item.type === 'string' && !item.enum
        ? fileKinds(path, { ...item, ...(schema.description ? { description: schema.description } : {}), examples: [schema.examples, item.examples] })
        : null;
    if (kinds) {
      const max = Math.min(schema.maxItems ?? MAX_INPUT_FILES, MAX_INPUT_FILES);
      return [{ ...base, label: labelOf(path, true), type: 'media', accepts: kinds, max }];
    }
  }
  if (schema.type === 'object' && schema.properties && path.length < 3) {
    const inner = new Set(schema.required);
    return ordered(schema).flatMap(([name, property]) =>
      toField([...path, name], resolve(property, schemas), schemas, required && inner.has(name), optionalParent || !required),
    );
  }

  const options = schema.enum?.filter(scalar);
  if (options && options.length > 0) {
    if (scalar(value) && !options.includes(value)) options.unshift(value);
    return [{ ...base, type: 'select', options, ...(scalar(value) ? { default: value } : {}) }];
  }
  if (schema.type === 'boolean') {
    if (typeof value === 'boolean') return [{ ...base, type: 'boolean', default: value }];
    return [{ ...base, type: 'select', options: [true, false] }];
  }
  if (schema.type === 'integer' || schema.type === 'number') {
    const integer = schema.type === 'integer' && (typeof value !== 'number' || Number.isInteger(value));
    const nudge = integer ? 1 : 0.001;
    let min = schema.minimum ?? (typeof schema.exclusiveMinimum === 'number' ? schema.exclusiveMinimum + nudge : undefined);
    let max = schema.maximum ?? (typeof schema.exclusiveMaximum === 'number' ? schema.exclusiveMaximum - nudge : undefined);
    // Some models ship a default outside of their own limits.
    if (typeof value === 'number' && min !== undefined && value < min) min = undefined;
    if (typeof value === 'number' && max !== undefined && value > max) max = undefined;
    return [
      {
        ...base, type: 'number', integer,
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        ...(typeof value === 'number' ? { default: value } : {}),
      },
    ];
  }
  if (schema.type === 'string') {
    const kinds = fileKinds(path, schema);
    // A default URL is a demo file of the provider: leaving the port empty keeps it.
    if (kinds) return [{ ...base, label: labelOf(path, true), type: 'media', accepts: kinds }];
    const text = typeof value === 'string' ? value : undefined;
    const name = words(path.at(-1)!);
    return [
      {
        ...base, type: 'text',
        multiline: /prompt|text|lyric|script|caption|instruction|message|transcript/.test(name) || (text?.length ?? 0) > 60,
        ...(text !== undefined ? { default: text } : {}),
        ...(schema.maxLength ? { maxLength: Math.max(schema.maxLength, text?.length ?? 0) } : {}),
      },
    ];
  }
  return [
    {
      ...base, type: 'json',
      shape: schema.type === 'array' ? 'array' : schema.type === 'object' ? 'object' : 'any',
      ...(value !== undefined ? { default: value } : {}),
      ...(schema.examples?.[0] !== undefined ? { example: schema.examples[0] } : {}),
    },
  ];
}

function readFields(source: ModelSource): ModelField[] {
  const input = resolve(source.input, source.schemas);
  const required = new Set(input.required);
  return ordered(input)
    .filter(([name]) => !HIDDEN.has(name))
    .flatMap(([name, property]) =>
      toField([name], resolve(property, source.schemas), source.schemas, required.has(name), false),
    );
}

/* ── Outputs ─────────────────────────────────────────────────────────────── */

/** Diagnostics that nobody connects to anything. */
const NOISE =
  /^(timings?|metrics|has_nsfw.*|nsfw.*|logs?|inference.*|request_id|debug.*|usage.*|cost|billable.*|error|partial|finish_reason)$/;
/** The point of a model that answers with words; everything else is a detail. */
const ANSWER = /^(output|text|transcription|results?|caption|answer)$/;

const isFile = (schema: Schema) => schema.type === 'object' && schema.properties?.url !== undefined;

/** The provider rarely says what a file is, so everything that hints at it is asked, best first. */
function outputKind(source: ModelSource, path: string[], schema: Schema, example: unknown, fields: ModelField[]): FieldKind {
  const samples = urls([example, schema.examples]);
  for (const sample of samples) {
    const kind = byExtension(sample);
    if (kind) return kind;
  }
  // A known extension that is not media: a 3D model, an archive, subtitles, an SVG.
  if (samples.some((sample) => /\.[a-z0-9]{2,5}$/i.test(pathOf(sample)))) return 'string';

  const name = words(path.join(' '));
  const said = `${name} ${words(schema.title ?? '')}`;
  if (path.length > 0 && NOT_MEDIA.test(name)) return 'string';
  const byName = named(said, NAMES) ?? named(name, HINTS);
  if (byName) return byName;

  if (source.provider === 'replicate') {
    const formats = fields.flatMap((field) =>
      field.type === 'select' && /format/.test(field.name) ? field.options.map((option) => `x.${option}`) : [],
    );
    for (const kind of KINDS) if (formats.some((format) => EXTENSIONS[kind].test(format))) return kind;
  }
  const about = words(`${source.about} ${source.title} ${source.description}`);
  const arrow = /\bto (video|audio|speech|music|image|3d)\b/.exec(about)?.[1];
  if (arrow === '3d') return 'string';
  if (arrow) return arrow === 'video' || arrow === 'image' ? arrow : 'audio';
  if (/\bsvg\b|\b3d\b/.test(about)) return 'string';
  if (fields.some((field) => /^(fps|num_frames|frames_per_second|video_length)$/.test(field.name))) return 'video';
  const input = fields.find((field) => field.type === 'media')?.accepts;
  return first(about) ?? first(words(schema.description ?? '')) ?? (input?.length === 1 ? input[0]! : 'image');
}

type Draft = ModelOutput & { json?: true; noise?: true };

function toOutput(source: ModelSource, path: string[], raw: Schema, example: unknown, fields: ModelField[]): Draft[] {
  const schema = resolve(raw, source.schemas);
  const name = path.join('.') || 'output';
  const base = { name, path, label: path.length > 0 ? labelOf(path, true) : 'Result' };
  const file = (item: Schema, max?: number): ModelOutput[] => {
    const about = { ...item, title: schema.title ?? '', examples: [schema.examples, item.examples] };
    const kind = outputKind(source, path, about, example, fields);
    return [{ ...base, kind, ...(kind === 'string' ? { link: true } : {}), ...(max ? { max } : {}) }];
  };

  if (isFile(schema)) return file(schema);
  if (schema.type === 'string') return schema.format === 'uri' || (path.length > 0 && fileKinds(path, schema)) ? file(schema) : [{ ...base, kind: 'string' }];
  if (schema.type === 'integer' || schema.type === 'number') return [{ ...base, kind: 'number' }];
  if (schema.type === 'array' && schema.items) {
    const item = resolve(schema.items, source.schemas);
    const max = Math.min(schema.maxItems ?? MAX_OUTPUT_FILES, MAX_OUTPUT_FILES);
    if (isFile(item) || (item.type === 'string' && item.format === 'uri')) return file(item, max);
    // Text that a language model streams piece by piece.
    if (item.type === 'string') return [{ ...base, kind: 'string' }];
  }
  if (schema.type === 'object' && schema.properties && path.length < 2) {
    return ordered(schema).flatMap(([key, property]) => {
      const found = toOutput(source, [...path, key], property, isObject(example) ? example[key] : undefined, fields);
      return NOISE.test(key) ? found.map((output): Draft => ({ ...output, noise: true })) : found;
    });
  }
  if (path.length === 0) {
    // "Any": only an example can tell.
    const sample = urls(example);
    if (sample.length > 0) return file(schema, Array.isArray(example) ? MAX_OUTPUT_FILES : undefined);
    if (typeof example === 'number') return [{ ...base, kind: 'number' }];
  }
  return [{ ...base, kind: 'string', json: true }];
}

function readOutputs(source: ModelSource, fields: ModelField[]): ModelOutput[] {
  const all = toOutput(source, [], source.output, source.exampleOutput, fields);
  const isValue = (output: Draft) => (output.kind === 'string' && !output.link) || output.kind === 'number';
  const useful = all.filter((output) => !output.noise && !(isValue(output) && output.path.length > 1));
  // The first output gives the node its preview, so it has to be what the model is for.
  const made = /\bto (video|audio|speech|music|image)\b/.exec(words(source.about))?.[1];
  const purpose = made === 'speech' || made === 'music' ? 'audio' : made;
  const rank = (output: Draft) =>
    isValue(output)
      ? ANSWER.test(output.name) ? 10 : output.json ? 12 : 11
      : (output.kind === purpose ? 0 : output.kind === 'string' ? 4 : 2) + Math.min(output.path.length, 2) / 2;
  return (useful.length > 0 ? useful : all)
    .map((output, i) => ({ output, order: rank(output) + i / 1000 }))
    .sort((a, b) => a.order - b.order)
    .map(({ output: { json: _, noise: __, ...output } }) => output);
}

/* ── Together ────────────────────────────────────────────────────────────── */

export function readModel(source: ModelSource): ModelManifest {
  const fields = readFields(source);
  return {
    type: modelType(source.provider, source.model),
    provider: source.provider,
    model: source.model,
    version: source.version,
    title: source.title,
    description: tidy(source.description) ?? '',
    fields,
    outputs: readOutputs(source, fields),
  };
}
