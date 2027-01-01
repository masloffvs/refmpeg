import {
  defineNode, inList, NodeError, Param, Port,
  type AnyNodeDefinition, type MediaFile, type ParamDef, type PortDef,
} from '@remppeg/node-sdk';
import { z } from 'zod';
import type { ModelField, ModelManifest, ModelOutput } from './manifest.ts';

type Param_ = Exclude<ModelField, { type: 'media' }>;

/** Params worth driving from other nodes. All of them would bury the card under ports. */
const CONNECTABLE = /prompt|text|lyric|script|caption|seed|duration|width|height/;

const typeOf = (value: unknown) => (Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value);

function jsonParam(field: Param_ & { type: 'json' }): ParamDef<string> {
  const example = field.example === undefined ? undefined : JSON.stringify(field.example);
  return {
    ...Param.text({
      label: `${field.label} (JSON)`,
      default: field.default === undefined ? '' : JSON.stringify(field.default),
      multiline: true,
      ...(field.description ? { description: field.description } : {}),
      placeholder: example ? example.slice(0, 200) : field.shape === 'array' ? '[…]' : '{…}',
    }),
    schema: z.string().max(100_000).refine((text) => {
      if (text.trim() === '') return true;
      try {
        return field.shape === 'any' || typeOf(JSON.parse(text)) === field.shape;
      } catch {
        return false;
      }
    }, field.shape === 'array' ? 'Нужен JSON-массив' : field.shape === 'object' ? 'Нужен JSON-объект' : 'Нужен JSON'),
  };
}

function toParam(field: Param_): ParamDef {
  const about = field.description ? { description: field.description } : {};
  const connectable = field.required || CONNECTABLE.test(field.name);
  switch (field.type) {
    case 'number': {
      const limits = {
        ...(field.min !== undefined ? { min: field.min } : {}),
        ...(field.max !== undefined ? { max: field.max } : {}),
      };
      const range = (field.max ?? Infinity) - (field.min ?? -Infinity);
      const common = {
        label: field.label, ...about, ...limits, integer: field.integer, connectable,
        ...(field.integer ? {} : { step: range <= 2 ? 0.01 : 0.1 }),
      };
      if (field.default === undefined) return Param.optionalNumber(common);
      // Dragging through four billion seeds is of no use.
      return Param.number({ ...common, default: field.default, slider: range <= 5000 });
    }
    case 'boolean':
      return Param.boolean({ label: field.label, default: field.default, ...about });
    case 'select': {
      const options = field.options.map((value) => ({
        value: String(value),
        label: value === true ? 'Да' : value === false ? 'Нет' : String(value),
      }));
      if (field.default !== undefined) return Param.select({ label: field.label, ...about, default: String(field.default), options });
      if (field.required) return Param.select({ label: field.label, ...about, default: options[0]!.value, options });
      return Param.select({ label: field.label, ...about, default: '', options: [{ value: '', label: 'Авто' }, ...options] });
    }
    case 'text':
      return Param.text({
        label: field.label, ...about, default: field.default ?? '', multiline: field.multiline, connectable,
        maxLength: field.maxLength ?? 100_000,
      });
    case 'json':
      return jsonParam(field);
  }
}

/** The value for the provider, or undefined to leave the field out. */
function toValue(field: Param_, value: unknown): unknown {
  switch (field.type) {
    case 'select':
      return field.options.find((option) => String(option) === value);
    case 'text':
      // Clearing a text that has a default is a choice; an empty one that never had it is not.
      return value === '' && !field.default ? undefined : value;
    case 'json':
      return String(value).trim() === '' ? undefined : JSON.parse(String(value));
    default:
      return value ?? undefined;
  }
}

function put(target: Record<string, unknown>, path: string[], value: unknown): void {
  const inner = path.slice(0, -1).reduce((at, key) => (at[key] ??= {}) as Record<string, unknown>, target);
  inner[path.at(-1)!] = value;
}

/** The request body, with `MediaFile`s where the provider expects URLs. */
export function buildInput(
  manifest: Pick<ModelManifest, 'fields'>,
  inputs: Readonly<Record<string, unknown>>,
  params: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const values = manifest.fields.map((field) => {
    if (field.type !== 'media') {
      const value = toValue(field, params[field.name]);
      return { field, value, touched: value !== undefined && value !== field.default };
    }
    const files = field.max ? inList(inputs, field.name) : [];
    const value = field.max ? (files.length > 0 ? files : undefined) : inputs[field.name];
    return { field, value, touched: value !== undefined };
  });
  // An optional object full of defaults is left out, or its defaults would switch the feature on.
  const used = new Set(values.filter(({ touched }) => touched).map(({ field }) => field.path[0]));
  const body: Record<string, unknown> = {};
  for (const { field, value } of values) {
    if (value === undefined || (field.optionalParent && !used.has(field.path[0]))) continue;
    put(body, field.path, value);
  }
  return body;
}

const at = (value: unknown, path: string[]) =>
  path.reduce<unknown>((inner, key) => (inner as Record<string, unknown> | null | undefined)?.[key], value);
const urlOf = (value: unknown): string | undefined => {
  const url = typeof value === 'object' && value !== null ? (value as { url?: unknown }).url : value;
  return typeof url === 'string' && url !== '' ? url : undefined;
};
const portNames = (output: ModelOutput) =>
  output.max ? Array.from({ length: output.max }, (_, i) => `${output.name}.${i + 1}`) : [output.name];

/** Finds the declared outputs in the answer. Files are still URLs here. */
export function readOutput(manifest: Pick<ModelManifest, 'outputs'>, answer: unknown): Record<string, string | number> {
  const result: Record<string, string | number> = {};
  for (const output of manifest.outputs) {
    const value = at(answer, output.path);
    if (value === undefined || value === null) continue;
    if (output.kind === 'number') {
      if (typeof value === 'number') result[output.name] = value;
    } else if (output.kind === 'string' && !output.link) {
      result[output.name] =
        typeof value === 'string'
          ? value
          : Array.isArray(value) && value.every((part) => typeof part === 'string')
            ? value.join('')
            : JSON.stringify(value);
    } else {
      // Some models return one file where the schema promises a list, and the other way round.
      const files = (Array.isArray(value) ? value : [value]).map(urlOf).filter((url) => url !== undefined);
      portNames(output).forEach((name, i) => files[i] !== undefined && (result[name] = files[i]));
    }
  }
  return result;
}

const PROVIDER_LABEL = { fal: 'fal.ai', replicate: 'Replicate', huggingface: 'Hugging Face', apipass: 'ApiPass', tooken: 'Tooken' } as const;
const ICONS = {
  video: 'material-symbols:movie-edit-outline-rounded',
  audio: 'material-symbols:music-cast-outline-rounded',
  image: 'material-symbols:image-search-outline-rounded',
  string: 'material-symbols:chat-outline-rounded',
  number: 'material-symbols:numbers-rounded',
} as const;

/** Turns a stored description of a model into a node like any other. */
export function defineModel(manifest: ModelManifest): AnyNodeDefinition {
  const media = manifest.fields.filter((field) => field.type === 'media');
  const settings = manifest.fields.filter((field) => field.type !== 'media');

  const inputs: Record<string, PortDef> = {};
  for (const field of media) {
    const [kind, ...accepts] = field.accepts;
    const options = { label: field.label, accepts, ...(field.description ? { description: field.description } : {}) };
    if (field.max) Object.assign(inputs, Port.list(kind!, field.name, { ...options, max: field.max, min: field.required ? 1 : 0 }));
    else inputs[field.name] = Port[kind!]({ ...options, optional: !field.required });
  }
  const outputs: Record<string, PortDef> = {};
  for (const output of manifest.outputs) {
    const label = output.link ? `${output.label} (ссылка)` : output.label;
    if (output.max) Object.assign(outputs, Port.list(output.kind, output.name, { label, max: output.max }));
    else outputs[output.name] = Port[output.kind]({ label, optional: true });
  }

  return defineNode({
    id: manifest.type,
    runtime: 'remote',
    meta: {
      title: manifest.title,
      category: 'ai',
      icon: ICONS[manifest.outputs[0]?.kind ?? 'image'],
      description: [`${PROVIDER_LABEL[manifest.provider]} · ${manifest.model}`, manifest.description].filter(Boolean).join('\n'),
    },
    inputs,
    outputs,
    params: {
      account: Param.account({ provider: manifest.provider }),
      ...Object.fromEntries(settings.map((field) => [field.name === 'account' ? 'account_' : field.name, toParam(field)])),
    } as Record<string, ParamDef>,
    validate(params) {
      const empty = settings.find(
        (field) => field.required && (field.type === 'text' || field.type === 'json') && String(params[field.name] ?? '').trim() === '',
      );
      return empty ? `Заполните «${empty.label}»` : null;
    },
    async processing({ inputs, params, ctx }) {
      const answer = await ctx.callModel({
        provider: manifest.provider,
        accountId: params.account as string,
        model: manifest.model,
        version: manifest.version,
        input: buildInput(manifest, inputs, params.account_ === undefined ? params : { ...params, account: params.account_ }),
      });
      const result = readOutput(manifest, answer);
      if (Object.keys(result).length === 0) {
        throw new NodeError(`Модель не вернула результат: ${JSON.stringify(answer)?.slice(0, 300) ?? 'пустой ответ'}`);
      }
      const files = manifest.outputs.filter(({ kind }) => kind !== 'string' && kind !== 'number');
      await Promise.all(
        files.flatMap((output) =>
          portNames(output)
            .filter((name) => result[name] !== undefined)
            .map(async (name) => {
              result[name] = await ctx.download(String(result[name]), output.kind as MediaFile['kind']);
            }),
        ),
      );
      return result;
    },
  });
}
