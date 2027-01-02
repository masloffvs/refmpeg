import { z } from 'zod';
import {
  FIELD_KINDS, type CharacterValue, type MediaFile, type MediaKind, type ScalarKind,
} from './media.ts';

/** A port that the user names: what a project takes or gives back. */
export const fieldSchema = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,31}$/, 'Имя поля: латиница, цифры и _, начинается не с цифры'),
  kind: z.enum(FIELD_KINDS),
});
export type Field = z.infer<typeof fieldSchema>;
export const MAX_FIELDS = 12;

export interface ScenePoint {
  x: number;
  y: number;
}

/** Settings of an equalizer to start from, a gain in dB for each band. */
export interface EqualizerPreset {
  readonly label: string;
  readonly gains: readonly number[];
}

export interface SelectOption<V extends string = string> {
  readonly value: V;
  readonly label: string;
  /** More words a long list is searched by. */
  readonly search?: string;
  /** Offered only while the parameter named by `filterBy` has this value. */
  readonly when?: string;
}

/** Serializable description of the control the inspector renders. */
export type ParamControl =
  | {
      type: 'number';
      min: number | undefined;
      max: number | undefined;
      step: number;
      unit: string | undefined;
      slider: boolean;
      /** `null` is allowed and means that the provider decides. */
      nullable?: boolean;
    }
  | { type: 'boolean' }
  | { type: 'select'; options: readonly SelectOption[]; filterBy?: string }
  | { type: 'text'; multiline: boolean; placeholder: string | undefined }
  | { type: 'color'; sampleFrom?: string }
  | { type: 'timecode'; min: number; max: number | undefined }
  | { type: 'asset'; accept: MediaKind }
  /** A character from the character editor, shared by all projects. */
  | { type: 'character' }
  | { type: 'fields' }
  /** Points around a listener; `sources` names the inputs they belong to, in order. */
  | { type: 'scene'; sources: readonly string[] }
  /** The gain of each band of an equalizer, from −limit to limit dB. */
  | { type: 'equalizer'; frequencies: readonly number[]; limit: number; presets: readonly EqualizerPreset[] }
  /** A point of the frame of input `sampleFrom`, in percent; `partner` holds the other end of a line. */
  | { type: 'point'; sampleFrom: string; partner?: string }
  /** `provider` is a name, or `{ from }`: the parameter of the node that names it. */
  /** An optional one lets the node run without a paying account. */
  | { type: 'account'; provider: string | { from: string }; optional?: boolean };

/**
 * `S` is the value stored in the graph, `R` is what `processing()` sees.
 * They only differ for assets: an id at rest, a downloaded file at run time.
 */
export interface ParamDef<S = any, R = S> {
  readonly schema: z.ZodType<S>;
  readonly label: string;
  readonly description: string | undefined;
  readonly default: S;
  readonly control: ParamControl;
  /** When set, the param also gets an input handle and an edge can drive its value. */
  readonly connectable: ScalarKind | null;
  /** Type-level only. */
  readonly __runtime?: R;
}

interface BaseOptions<S> {
  label: string;
  default: S;
  description?: string;
}

const num = (value: number) => String(Number(value.toFixed(4)));

function boundedNumber(min: number | undefined, max: number | undefined, integer: boolean) {
  let schema = z.number({ error: 'Нужно число' });
  if (integer) schema = schema.int('Нужно целое число');
  if (min !== undefined) schema = schema.min(min, `Не меньше ${num(min)}`);
  if (max !== undefined) schema = schema.max(max, `Не больше ${num(max)}`);
  return schema;
}

export const Param = {
  number(
    o: BaseOptions<number> & {
      min?: number;
      max?: number;
      step?: number;
      unit?: string;
      integer?: boolean;
      /** Defaults to true when both bounds are known. */
      slider?: boolean;
      connectable?: boolean;
    },
  ): ParamDef<number> {
    return {
      schema: boundedNumber(o.min, o.max, o.integer ?? false),
      label: o.label,
      description: o.description,
      default: o.default,
      connectable: o.connectable ? 'number' : null,
      control: {
        type: 'number',
        min: o.min,
        max: o.max,
        step: o.step ?? (o.integer ? 1 : 0.1),
        unit: o.unit,
        slider: o.slider ?? (o.min !== undefined && o.max !== undefined),
      },
    };
  },

  /** A number that may be left empty, e.g. a seed. */
  optionalNumber(
    o: Omit<BaseOptions<number>, 'default'> & {
      min?: number; max?: number; step?: number; integer?: boolean; connectable?: boolean;
    },
  ): ParamDef<number | null> {
    return {
      schema: boundedNumber(o.min, o.max, o.integer ?? false).nullable(),
      label: o.label,
      description: o.description,
      default: null,
      connectable: o.connectable ? 'number' : null,
      control: {
        type: 'number', min: o.min, max: o.max, step: o.step ?? (o.integer ? 1 : 0.1), unit: undefined,
        slider: false, nullable: true,
      },
    };
  },

  boolean(o: BaseOptions<boolean>): ParamDef<boolean> {
    return {
      schema: z.boolean(),
      label: o.label,
      description: o.description,
      default: o.default,
      connectable: null,
      control: { type: 'boolean' },
    };
  },

  select<const V extends string>(
    o: BaseOptions<NoInfer<V>> & { options: readonly SelectOption<V>[]; filterBy?: string },
  ): ParamDef<V> {
    const values = o.options.map((option) => option.value);
    return {
      schema: z.enum(values as unknown as [V, ...V[]]) as unknown as z.ZodType<V>,
      label: o.label,
      description: o.description,
      default: o.default,
      connectable: null,
      control: { type: 'select', options: o.options, ...(o.filterBy ? { filterBy: o.filterBy } : {}) },
    };
  },

  text(
    o: BaseOptions<string> & {
      multiline?: boolean;
      placeholder?: string;
      maxLength?: number;
      connectable?: boolean;
    },
  ): ParamDef<string> {
    const max = o.maxLength ?? 2000;
    return {
      schema: z.string().max(max, `Не длиннее ${max} символов`),
      label: o.label,
      description: o.description,
      default: o.default,
      connectable: o.connectable ? 'string' : null,
      control: { type: 'text', multiline: o.multiline ?? false, placeholder: o.placeholder },
    };
  },

  /** sampleFrom names a video input whose frames can be sampled in the inspector. */
  color(o: BaseOptions<string> & { sampleFrom?: string }): ParamDef<string> {
    return {
      schema: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Цвет в формате #RRGGBB'),
      label: o.label,
      description: o.description,
      default: o.default,
      connectable: null,
      control: { type: 'color', sampleFrom: o.sampleFrom },
    };
  },

  /** Seconds in the graph, `HH:MM:SS.mmm` in the inspector. */
  timecode(
    o: BaseOptions<number> & { min?: number; max?: number; connectable?: boolean },
  ): ParamDef<number> {
    const min = o.min ?? 0;
    return {
      schema: boundedNumber(min, o.max, false),
      label: o.label,
      description: o.description,
      default: o.default,
      connectable: o.connectable ? 'number' : null,
      control: { type: 'timecode', min, max: o.max },
    };
  },

  /**
   * A keystore account of `provider`: whose budget pays. Not a part of the cache key, because the
   * same request gives the same result no matter who paid for it.
   */
  account(o: { provider: string | { from: string }; optional?: boolean }): ParamDef<string | null, string> {
    return {
      schema: z.uuid().nullable(),
      label: 'Account',
      description: undefined,
      default: null,
      connectable: null,
      control: { type: 'account', provider: o.provider, ...(o.optional ? { optional: true } : {}) },
    };
  },

  /** Where the sources of sound stand around a listener: x and y from −1 to 1, y ahead. */
  scene(o: BaseOptions<ScenePoint[]> & { sources: readonly string[] }): ParamDef<ScenePoint[]> {
    const axis = z.number().min(-1).max(1);
    return {
      schema: z.array(z.object({ x: axis, y: axis })).length(o.sources.length),
      label: o.label,
      description: o.description,
      default: o.default,
      connectable: null,
      control: { type: 'scene', sources: o.sources },
    };
  },

  /** The gains of the bands of an equalizer, drawn as a curve that is dragged. */
  equalizer(
    o: BaseOptions<number[]> & { frequencies: readonly number[]; limit: number; presets: readonly EqualizerPreset[] },
  ): ParamDef<number[]> {
    return {
      schema: z.array(boundedNumber(-o.limit, o.limit, false)).length(o.frequencies.length, `Нужно ${o.frequencies.length} полос`),
      label: o.label,
      description: o.description,
      default: o.default,
      connectable: null,
      control: { type: 'equalizer', frequencies: o.frequencies, limit: o.limit, presets: o.presets },
    };
  },

  /** A place in the frame, clicked in the inspector. Both numbers are percent of the frame. */
  point(o: BaseOptions<ScenePoint> & { sampleFrom: string; partner?: string }): ParamDef<ScenePoint> {
    const axis = z.number().min(0).max(100);
    return {
      schema: z.object({ x: axis, y: axis }),
      label: o.label,
      description: o.description,
      default: o.default,
      connectable: null,
      control: { type: 'point', sampleFrom: o.sampleFrom, ...(o.partner ? { partner: o.partner } : {}) },
    };
  },

  /** A list of named ports, written by the user. */
  fields(o: { label: string; description?: string }): ParamDef<Field[]> {
    return {
      schema: z
        .array(fieldSchema)
        .max(MAX_FIELDS, `Не больше ${MAX_FIELDS} полей`)
        .refine((fields) => new Set(fields.map((field) => field.name)).size === fields.length, 'Имена полей повторяются'),
      label: o.label,
      description: o.description,
      default: [],
      connectable: null,
      control: { type: 'fields' },
    };
  },

  /** A character: an id in the graph, their description and photos at run time. */
  character(o: { label: string; description?: string }): ParamDef<string | null, CharacterValue> {
    return {
      schema: z.uuid().nullable(),
      label: o.label,
      description: o.description,
      default: null,
      connectable: null,
      control: { type: 'character' },
    };
  },

  /** A file from the project's media library. */
  asset<const K extends MediaKind>(o: {
    label: string;
    accept: K;
    description?: string;
  }): ParamDef<string | null, MediaFile<K>> {
    return {
      schema: z.uuid().nullable(),
      label: o.label,
      description: o.description,
      default: null,
      connectable: null,
      control: { type: 'asset', accept: o.accept },
    };
  },
} as const;

export type ParamMap = Readonly<Record<string, ParamDef>>;

/** Param values as `processing()` sees them. */
export type ParamValues<P extends ParamMap> = {
  readonly [N in keyof P]: P[N] extends ParamDef<any, infer R> ? R : never;
};

/** Param values as the graph stores them. */
export type StoredParams<P extends ParamMap> = {
  readonly [N in keyof P]: P[N] extends ParamDef<infer S, any> ? S : never;
};
