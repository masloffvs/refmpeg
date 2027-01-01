import { z } from 'zod';
import type { FFmpegCommand } from './ffmpeg.ts';
import type { MediaFile, MediaInfo, MediaKind } from './media.ts';
import type { InputValues, OutputValues, PortMap } from './port.ts';
import type { ParamMap, ParamValues, StoredParams } from './param.ts';

export const NODE_CATEGORIES = {
  source: { label: 'Источники', icon: 'material-symbols:input-rounded' },
  editing: { label: 'Монтаж', icon: 'material-symbols:content-cut-rounded' },
  transform: { label: 'Трансформация', icon: 'material-symbols:transform-rounded' },
  color: { label: 'Цвет и эффекты', icon: 'material-symbols:palette-outline-rounded' },
  composite: { label: 'Композитинг', icon: 'material-symbols:layers-outline-rounded' },
  ai: { label: 'Нейросети', icon: 'material-symbols:neurology-outline-rounded' },
  vision: { label: 'Google ML', icon: 'material-symbols:visibility-outline-rounded' },
  optics: { label: 'Оптика', icon: 'material-symbols:camera-outline-rounded' },
  reels: { label: 'Reels', icon: 'material-symbols:smartphone-outline' },
  remotion: { label: 'Remotion', icon: 'material-symbols:animation-rounded' },
  audio: { label: 'Звук', icon: 'material-symbols:graphic-eq-rounded' },
  text: { label: 'Текст', icon: 'material-symbols:text-fields-rounded' },
  character: { label: 'Персонажи', icon: 'material-symbols:person-outline-rounded' },
  logic: { label: 'Логика', icon: 'material-symbols:alt-route-rounded' },
  adapter: { label: 'Адаптеры', icon: 'material-symbols:sync-alt-rounded' },
  value: { label: 'Значения', icon: 'material-symbols:data-object-rounded' },
  output: { label: 'Экспорт', icon: 'material-symbols:movie-outline-rounded' },
  project: { label: 'Проекты', icon: 'material-symbols:api-rounded' },
} as const;
export type NodeCategory = keyof typeof NODE_CATEGORIES;

export interface NodeMeta {
  title: string;
  category: NodeCategory;
  /** Iconify name; the web build fails if the icon does not exist. */
  icon: `material-symbols:${string}`;
  description: string;
}

/** A request to a neural network of a provider whose keys are in the keystore. */
export interface ModelCall {
  provider: 'fal' | 'replicate' | 'huggingface' | 'apipass' | 'tooken' | 'fishaudio' | 'gemini';
  /** The budget that pays. */
  accountId: string;
  model: string;
  version?: string | null;
  /** The provider's own JSON. A `MediaFile` anywhere inside is uploaded and replaced by its URL. */
  input: Record<string, unknown>;
}

/** One run of an uploaded Remotion project. */
export interface ProjectRender {
  /** SHA-256 of the archive. */
  archive: string;
  outputs: { name: string; composition: string; type: MediaKind; transparent: boolean; frame?: number | undefined }[];
  /** Input props of the composition, by name. */
  props: Record<string, unknown>;
  /** The connected files, by prop name. */
  media: Record<string, MediaFile>;
  /** Null leaves it to the composition. */
  size: { width: number | null; height: number | null; fps: number | null; duration: number | null };
}

/** One run of a model, or of a drawing, in the ML service. */
export interface MlTask {
  task: 'background' | 'track' | 'reframe' | 'transcribe' | 'chat' | 'mark';
  /** The files it works on, by their role. */
  inputs: Record<string, MediaFile>;
  options: Record<string, unknown>;
}

/** Everything a node may touch while it runs. Implemented by the worker. */
export interface ProcessingContext {
  /** Aborted when the user cancels the run. ffmpeg()/ffprobe() already honour it. */
  readonly signal: AbortSignal;
  ffmpeg(): FFmpegCommand;
  ffprobe(path: string): Promise<MediaInfo>;
  /** Reserves a unique path inside the job directory, removed when the job ends. */
  tempFile(extension: string): string;
  /** Writes a text file into the job directory: filter textfiles, concat lists. */
  writeText(extension: string, content: string): Promise<string>;
  /**
   * Only for `runtime: 'remote'`. Resolves with the output JSON as the provider sent it. A paid
   * request survives a crash of the worker: the next attempt picks up the same one.
   */
  callModel(call: ModelCall): Promise<unknown>;
  /** Set in a draft render for a node that would pay: `processing()` must not ask a provider. */
  readonly draft?: boolean;
  /** The free speech synthesizer of the server; resolves with the path of a wav file. */
  speak(text: string): Promise<string>;
  /** Renders a project in the renderer service; resolves with the path of each output. */
  renderProject(render: ProjectRender): Promise<Record<string, string>>;
  /** Runs a local model (MediaPipe, Whisper); resolves with the path of each output. */
  ml(task: MlTask): Promise<Record<string, string>>;
  /** Local path of a sound of the library, which has to have been activated with its password. */
  librarySound(id: string): Promise<string>;
  /** The same for a clip of the transition library. */
  libraryClip(id: string): Promise<string>;
  /** Contents of a text file, such as one a model wrote. */
  readText(path: string): Promise<string>;
  /** Saves a file the model returned, an https or a data URL, and returns its path. */
  download(url: string, kind: MediaKind): Promise<string>;
  /** 0–100. ffmpeg() reports by itself; call this only for non-ffmpeg work. */
  reportProgress(percent: number): void;
}

export interface NodeSpec<
  Id extends string,
  I extends PortMap,
  O extends PortMap,
  P extends ParamMap,
> {
  id: Id;
  /** Bump when `processing()` changes its result: it is part of the cache key. */
  version?: number;
  /**
   * `worker` (default) goes through the queue. `inline` nodes never touch ffmpeg and are
   * evaluated by the API while planning; returning an input's path forwards that file as is.
   * `remote` nodes mostly wait for somebody else's server, so they never hold up a render.
   */
  runtime?: 'worker' | 'inline' | 'remote';
  /**
   * In a draft render a node that pays is replaced by a stand-in made from its ports. Set when
   * `processing()` rather keeps from paying by itself, seeing `ctx.draft`.
   */
  draftsItself?: boolean;
  meta: NodeMeta;
  inputs: I;
  outputs: O;
  params: P;
  /** Cross-field rules that single-param schemas cannot express. Return an error or null. */
  validate?(params: StoredParams<NoInfer<P>>): string | null;
  processing(args: {
    inputs: InputValues<NoInfer<I>>;
    params: ParamValues<NoInfer<P>>;
    ctx: ProcessingContext;
  }): Promise<OutputValues<NoInfer<O>>> | OutputValues<NoInfer<O>>;
}

export interface NodeDefinition<
  Id extends string = string,
  I extends PortMap = PortMap,
  O extends PortMap = PortMap,
  P extends ParamMap = ParamMap,
> {
  readonly id: Id;
  readonly version: number;
  readonly runtime: 'worker' | 'inline' | 'remote';
  readonly draftsItself: boolean;
  readonly meta: NodeMeta;
  readonly inputs: I;
  readonly outputs: O;
  readonly params: P;
  readonly inputsSchema: z.ZodType<InputValues<I>>;
  readonly outputsSchema: z.ZodType<OutputValues<O>>;
  /** Fills defaults, so a partial object from an older graph still parses. */
  readonly paramsSchema: z.ZodType<StoredParams<P>>;
  readonly defaults: StoredParams<P>;
  /** Set on nodes whose ports are written into their params: the definition for those params. */
  readonly shape?: (params: Readonly<Record<string, unknown>>) => AnyNodeDefinition;
  validate(params: StoredParams<P>): string | null;
  processing(args: {
    inputs: InputValues<I>;
    params: ParamValues<P>;
    ctx: ProcessingContext;
  }): Promise<OutputValues<O>>;
}

/** A definition whose generics are erased: what registries, the planner and the UI work with. */
export interface AnyNodeDefinition extends Omit<
  NodeDefinition,
  'inputsSchema' | 'outputsSchema' | 'paramsSchema' | 'defaults' | 'validate' | 'processing'
> {
  readonly inputsSchema: z.ZodType<any>;
  readonly outputsSchema: z.ZodType<any>;
  readonly paramsSchema: z.ZodType<any>;
  readonly defaults: Readonly<Record<string, unknown>>;
  validate(params: any): string | null;
  processing(args: { inputs: any; params: any; ctx: ProcessingContext }): Promise<any>;
}

const mapValues = <T, R>(source: Readonly<Record<string, T>>, fn: (value: T) => R) =>
  Object.fromEntries(Object.entries(source).map(([key, value]) => [key, fn(value)]));

/** `video.trim` for built-in nodes, `fal:fal-ai/flux/dev` for models from a catalogue. */
const ID_PATTERN = /^([a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+|[a-z]+:[\w./-]+)$/;

export function defineNode<
  const Id extends string,
  const I extends PortMap,
  const O extends PortMap,
  const P extends ParamMap,
>(spec: NodeSpec<Id, I, O, P>): NodeDefinition<Id, I, O, P> {
  if (!ID_PATTERN.test(spec.id)) {
    throw new Error(`defineNode: id "${spec.id}" must look like "video.trim"`);
  }
  for (const [name, param] of Object.entries(spec.params)) {
    const parsed = param.schema.safeParse(param.default);
    if (!parsed.success) {
      throw new Error(`defineNode(${spec.id}): default of param "${name}" fails its own schema`);
    }
  }

  return {
    id: spec.id,
    version: spec.version ?? 1,
    runtime: spec.runtime ?? 'worker',
    draftsItself: spec.draftsItself ?? false,
    meta: spec.meta,
    inputs: spec.inputs,
    outputs: spec.outputs,
    params: spec.params,
    inputsSchema: z.object(mapValues(spec.inputs, (p) => p.schema)) as never,
    outputsSchema: z.object(mapValues(spec.outputs, (p) => p.outputSchema)) as never,
    paramsSchema: z.object(
      mapValues(spec.params, (p) => p.schema.default(p.default)),
    ) as never,
    defaults: mapValues(spec.params, (p) => p.default) as StoredParams<P>,
    validate: (params) => spec.validate?.(params) ?? null,
    processing: async (args) => spec.processing(args),
  };
}

/** An expected failure whose message is written for the user, not for the logs. */
export class NodeError extends Error {
  override readonly name = 'NodeError';
}
