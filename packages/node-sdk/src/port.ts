import { z } from 'zod';
import {
  characterValueSchema, isMediaKind, mediaFileSchema, type CharacterValue, type MediaFile, type MediaKind, type PortKind,
} from './media.ts';

/** The JS value `processing()` receives for a given port kind. */
export type RuntimeValue<K extends PortKind> = K extends MediaKind
  ? MediaFile<K>
  : K extends 'number'
    ? number
    : K extends 'character'
      ? CharacterValue
      : string;

/** The JS value `processing()` must return for a given port kind: media is returned as a path. */
export type ProducedValue<K extends PortKind> = K extends 'number'
  ? number
  : K extends 'character' ? CharacterValue : string;

export interface PortDef<
  K extends PortKind = PortKind,
  A extends PortKind = PortKind,
  O extends boolean = boolean,
> {
  readonly kind: K;
  /** Kinds an *input* takes without an adapter. Always includes `kind`. */
  readonly accepts: readonly A[];
  readonly label: string;
  readonly optional: O;
  /**
   * Name of the list this port is an item of. Optional items stay hidden until the one before
   * them is linked (or, for outputs, until the node has produced that many).
   */
  readonly sequence: string | null;
  /** For an output of a list: the param that says how many of the list the node will produce. */
  readonly countedBy?: string;
  readonly description: string | undefined;
  /** Validates the runtime value of an input port. */
  readonly schema: z.ZodType;
  /** Validates the value `processing()` returned for an output port. */
  readonly outputSchema: z.ZodType;
}

export interface PortOptions {
  label: string;
  optional?: boolean;
  /** Extra kinds this input can handle, e.g. an overlay that takes video or image. */
  accepts?: readonly PortKind[];
  description?: string;
}

type AcceptedBy<T extends PortOptions> = T extends { accepts: readonly (infer A extends PortKind)[] }
  ? A
  : never;
type OptionalOf<T extends PortOptions> = T extends { optional: true } ? true : false;

function runtimeSchema(kinds: readonly PortKind[]): z.ZodType {
  const options: z.ZodType[] = [];
  const media = kinds.filter(isMediaKind);
  if (media.length > 0) options.push(mediaFileSchema(media));
  if (kinds.includes('number')) options.push(z.number());
  if (kinds.includes('string')) options.push(z.string());
  if (kinds.includes('character')) options.push(characterValueSchema);
  return options.length === 1 ? options[0]! : z.union(options as [z.ZodType, z.ZodType]);
}

// Inferring from the whole options object (not from A/O directly) stops TypeScript from
// widening both to their constraints when the call sits inside `defineNode({ inputs })`.
const port =
  <K extends PortKind>(kind: K) =>
  <const T extends PortOptions>(options: T): PortDef<K, K | AcceptedBy<T>, OptionalOf<T>> => {
    const accepts = [...new Set<PortKind>([kind, ...(options.accepts ?? [])])] as (K | AcceptedBy<T>)[];
    const base = runtimeSchema(accepts);
    const output = kind === 'number'
      ? z.number()
      : kind === 'character' ? characterValueSchema : z.string().min(kind === 'string' ? 0 : 1);
    return {
      kind,
      accepts,
      label: options.label,
      optional: (options.optional ?? false) as OptionalOf<T>,
      sequence: null,
      description: options.description,
      schema: options.optional ? base.optional() : base,
      outputSchema: options.optional ? output.optional() : output,
    };
  };

export const SEQUENCE = [
  'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm',
  'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z',
] as const;
type SequenceName = (typeof SEQUENCE)[number];
type FirstTwo = 'a' | 'b';

export type SequencePorts<K extends PortKind> = {
  readonly [N in SequenceName]: PortDef<K, K, N extends FirstTwo ? false : true>;
};

/**
 * Inputs A to Z for nodes that take any number of files in order. The first two are required,
 * the rest appear on the canvas one by one as links are added. Read them with `inSequence()`.
 */
function sequence<K extends PortKind>(kind: K, options: { label: string }): SequencePorts<K> {
  const ports = SEQUENCE.map((name, i) => {
    const label = `${options.label} ${name.toUpperCase()}`;
    return [name, { ...port(kind)({ label, optional: i >= 2 }), sequence: kind }];
  });
  return Object.fromEntries(ports) as SequencePorts<K>;
}

/** Ports `<name>.1` to `<name>.<max>` that show up one by one. Read them with `inList()`. */
function list<K extends PortKind>(
  kind: K,
  name: string,
  options: PortOptions & {
    max: number;
    /** How many must be linked. */
    min?: number;
    /** Outputs only: the name of the param with their number, so that they show before any render. */
    countedBy?: string;
  },
): Record<string, PortDef<K, PortKind, true>> {
  const { max, min = 0, label, countedBy, ...rest } = options;
  const ports = Array.from({ length: max }, (_, i) => [
    `${name}.${i + 1}`,
    { ...port(kind)({ ...rest, label: max > 1 ? `${label} ${i + 1}` : label, optional: i >= min }), sequence: name, ...(countedBy ? { countedBy } : {}) },
  ]);
  return Object.fromEntries(ports) as Record<string, PortDef<K, PortKind, true>>;
}

/** The linked items of `Port.list()` in order, without the gaps. */
export const inList = <T>(inputs: Readonly<Record<string, T | undefined>>, name: string): T[] =>
  Object.keys(inputs)
    .filter((key) => /^\d+$/.test(key.slice(name.length + 1)) && key.startsWith(`${name}.`))
    .sort((a, b) => Number(a.slice(name.length + 1)) - Number(b.slice(name.length + 1)))
    .map((key) => inputs[key])
    .filter((value) => value !== undefined) as T[];

/** The linked inputs of `Port.sequence()` from A to Z, without the gaps. */
export const inSequence = <T>(inputs: { readonly [N in SequenceName]?: T | undefined }): T[] =>
  SEQUENCE.map((name) => inputs[name]).filter((value) => value !== undefined) as T[];

export const Port = {
  video: port('video'),
  audio: port('audio'),
  image: port('image'),
  number: port('number'),
  string: port('string'),
  character: port('character'),
  sequence,
  list,
} as const;

export type PortMap = Readonly<Record<string, PortDef>>;

export type InputValues<I extends PortMap> = {
  readonly [N in keyof I]: I[N] extends PortDef<PortKind, infer A, infer O>
    ? RuntimeValue<A> | (O extends true ? undefined : never)
    : never;
};

export type OutputValues<O extends PortMap> = {
  [N in keyof O]: O[N] extends PortDef<infer K, PortKind, infer Opt>
    ? ProducedValue<K> | (Opt extends true ? undefined : never)
    : never;
};
