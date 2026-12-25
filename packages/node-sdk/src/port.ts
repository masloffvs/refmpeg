import { z } from 'zod';
import { mediaFileSchema, type MediaFile, type MediaKind, type PortKind } from './media.ts';

/** The JS value `processing()` receives for a given port kind. */
export type RuntimeValue<K extends PortKind> = K extends MediaKind
  ? MediaFile<K>
  : K extends 'number'
    ? number
    : string;

/** The JS value `processing()` must return for a given port kind: media is returned as a path. */
export type ProducedValue<K extends PortKind> = K extends 'number' ? number : string;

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
  /** Part of `Port.sequence()`: optional ones stay hidden until the port before them is linked. */
  readonly sequence: boolean;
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
  const media = kinds.filter((k): k is MediaKind => k !== 'number' && k !== 'string');
  if (media.length > 0) options.push(mediaFileSchema(media));
  if (kinds.includes('number')) options.push(z.number());
  if (kinds.includes('string')) options.push(z.string());
  return options.length === 1 ? options[0]! : z.union(options as [z.ZodType, z.ZodType]);
}

// Inferring from the whole options object (not from A/O directly) stops TypeScript from
// widening both to their constraints when the call sits inside `defineNode({ inputs })`.
const port =
  <K extends PortKind>(kind: K) =>
  <const T extends PortOptions>(options: T): PortDef<K, K | AcceptedBy<T>, OptionalOf<T>> => {
    const accepts = [...new Set<PortKind>([kind, ...(options.accepts ?? [])])] as (K | AcceptedBy<T>)[];
    const base = runtimeSchema(accepts);
    return {
      kind,
      accepts,
      label: options.label,
      optional: (options.optional ?? false) as OptionalOf<T>,
      sequence: false,
      description: options.description,
      schema: options.optional ? base.optional() : base,
      outputSchema: kind === 'number' ? z.number() : z.string().min(kind === 'string' ? 0 : 1),
    };
  };

const SEQUENCE = [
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
    return [name, { ...port(kind)({ label, optional: i >= 2 }), sequence: true }];
  });
  return Object.fromEntries(ports) as SequencePorts<K>;
}

/** The linked inputs of `Port.sequence()` from A to Z, without the gaps. */
export const inSequence = <T>(inputs: { readonly [N in SequenceName]?: T | undefined }): T[] =>
  SEQUENCE.map((name) => inputs[name]).filter((value) => value !== undefined) as T[];

export const Port = {
  video: port('video'),
  audio: port('audio'),
  image: port('image'),
  number: port('number'),
  string: port('string'),
  sequence,
} as const;

export type PortMap = Readonly<Record<string, PortDef>>;

export type InputValues<I extends PortMap> = {
  readonly [N in keyof I]: I[N] extends PortDef<PortKind, infer A, infer O>
    ? RuntimeValue<A> | (O extends true ? undefined : never)
    : never;
};

export type OutputValues<O extends PortMap> = {
  [N in keyof O]: O[N] extends PortDef<infer K, PortKind, boolean> ? ProducedValue<K> : never;
};
