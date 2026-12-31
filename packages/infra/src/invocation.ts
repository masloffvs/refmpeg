import {
  isMediaArtifact, NodeError,
  type AnyNodeDefinition, type Artifact, type CharacterArtifact, type CharacterValue, type MediaArtifact, type MediaFile,
  type ProcessingContext,
} from '@remppeg/node-sdk';
import { computeInputHash, scalarHash } from '@remppeg/node-sdk/hash';
import { standInFor } from '@remppeg/nodes';
import type { Outputs } from './schema.ts';

/** A node with every input known: enough to look it up in the cache or to run it. */
export interface Invocation {
  definition: AnyNodeDefinition;
  inputHash: string;
  params: Record<string, unknown>;
  /** By input name. */
  inputs: Record<string, Artifact>;
  /** By param name, for `Param.asset`. */
  assets: Record<string, MediaArtifact>;
  /** By param name, for `Param.character`. */
  characters: Record<string, CharacterArtifact>;
  /** What `inputHash` is made of. */
  hashParts: Parameters<typeof computeInputHash>[0];
  /** A stand-in for a node that pays: no provider is asked. */
  draft?: boolean;
}

/** The planner and the worker both go through here, so they always agree on the hash. */
export function createInvocation(
  definition: AnyNodeDefinition,
  storedParams: Readonly<Record<string, unknown>>,
  bound: Readonly<Record<string, Artifact>>,
  findAsset: (id: string) => MediaArtifact | undefined,
  { draft = false, findCharacter }: { draft?: boolean; findCharacter?: (id: string) => CharacterArtifact | undefined } = {},
): Invocation {
  const raw: Record<string, unknown> = { ...storedParams };
  const inputs: Record<string, Artifact> = {};
  for (const [handle, artifact] of Object.entries(bound)) {
    const [scope, name] = handle.split(':', 2) as [string, string];
    if (scope === 'in') inputs[name] = artifact;
    else if ('value' in artifact) raw[name] = artifact.value;
  }

  const parsed = definition.paramsSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const label = definition.params[String(issue?.path[0])]?.label ?? 'Параметры';
    throw new NodeError(`${label}: ${issue?.message ?? 'неверное значение'}`);
  }
  const params = parsed.data as Record<string, unknown>;
  const invalid = definition.validate(params);
  if (invalid) throw new NodeError(invalid);

  const assets: Record<string, MediaArtifact> = {};
  const characters: Record<string, CharacterArtifact> = {};
  const hashedParams = { ...params };
  for (const [name, param] of Object.entries(definition.params)) {
    if (param.control.type === 'account') {
      if (!params[name] && !param.control.optional && !draft) throw new NodeError('Выберите аккаунт, который платит за запрос');
      // Paying from another budget must not buy the same result twice. Where the node also works
      // without one, whether there is one at all does change the result.
      if (param.control.optional) hashedParams[name] = !!params[name];
      else delete hashedParams[name];
    }
    if (param.control.type === 'character') {
      const character = findCharacter?.(String(params[name]));
      if (!character) throw new NodeError('Персонаж удалён или ещё не выбран');
      if (character.photos.length === 0) {
        throw new NodeError(`У персонажа «${character.name}» нет ни одной готовой фотографии`);
      }
      characters[name] = character;
      // Its photos and words, not its id: an edited character is drawn anew.
      hashedParams[name] = character.hash;
    }
    if (param.control.type !== 'asset') continue;
    const asset = findAsset(String(params[name]));
    if (!asset) throw new NodeError(`Файл «${param.label}» ещё не готов или удалён`);
    if (asset.kind !== param.control.accept) {
      throw new NodeError(`Нужен файл типа ${param.control.accept}, а выбран ${asset.kind}`);
    }
    assets[name] = asset;
    // Uploading the same file twice still hits the cache.
    hashedParams[name] = asset.hash;
  }

  const hashParts = {
    nodeType: definition.id,
    version: definition.version,
    params: hashedParams,
    inputs: Object.fromEntries(Object.entries(inputs).map(([name, a]) => [name, a.hash])),
  };
  return { definition, params, inputs, assets, characters, hashParts, inputHash: computeInputHash(hashParts) };
}

/** Raise when the stand-ins of a draft render change: they are cached like any result. */
const DRAFT_VERSION = 1;

/**
 * What a draft render does in place of a node that would pay a provider; null when it pays nobody.
 * A node that also works without an account is run that way. Any other gets a stand-in, cached
 * under a key of its own, so that a real render never takes it for a result.
 */
export function draftOf(invocation: Invocation): Invocation | null {
  const { definition, params, hashParts } = invocation;
  if (definition.runtime !== 'remote') return null;
  const accounts = Object.entries(definition.params).flatMap(([name, { control }]) =>
    control.type === 'account' ? [{ name, optional: control.optional }] : [],
  );
  if (accounts.every(({ name, optional }) => optional && !params[name])) return null;

  const free = { ...params };
  for (const { name } of accounts) free[name] = null;
  if (accounts.every(({ optional }) => optional)) {
    const parts = {
      ...hashParts,
      params: { ...hashParts.params, ...Object.fromEntries(accounts.map(({ name }) => [name, false])) },
    };
    return { ...invocation, params: free, hashParts: parts, inputHash: computeInputHash(parts) };
  }
  const parts = { ...hashParts, params: { ...hashParts.params, '@draft': DRAFT_VERSION } };
  return { ...invocation, params: free, draft: true, hashParts: parts, inputHash: computeInputHash(parts) };
}

export interface ExecutionHost {
  ctx: ProcessingContext;
  /** Local path of an input file. */
  pathOf(artifact: MediaArtifact): string;
  /** Stores a file that `processing()` created. */
  store(path: string, kind: MediaArtifact['kind']): Promise<MediaArtifact>;
}

export async function execute(invocation: Invocation, host: ExecutionHost): Promise<Outputs> {
  const { definition } = invocation;
  const byPath = new Map<string, MediaArtifact>();
  const toFile = (artifact: MediaArtifact): MediaFile => {
    const path = host.pathOf(artifact);
    byPath.set(path, artifact);
    return { kind: artifact.kind, path, hash: artifact.hash, info: artifact.info };
  };
  const byHash = new Map<string, CharacterArtifact>();
  const toCharacter = (artifact: CharacterArtifact): CharacterValue => {
    byHash.set(artifact.hash, artifact);
    const { hash, name, description } = artifact;
    const photos = artifact.photos.map(({ view, artifact: photo }) => ({ view, file: toFile(photo) as MediaFile<'image'> }));
    return { kind: 'character', hash, name, description, photos };
  };
  const inputs = definition.inputsSchema.parse(
    Object.fromEntries(
      Object.entries(invocation.inputs).map(([name, artifact]) => [
        name,
        artifact.kind === 'character' ? toCharacter(artifact) : isMediaArtifact(artifact) ? toFile(artifact) : artifact.value,
      ]),
    ),
  );
  const params = { ...invocation.params };
  for (const [name, asset] of Object.entries(invocation.assets)) params[name] = toFile(asset);
  for (const [name, character] of Object.entries(invocation.characters)) params[name] = toCharacter(character);

  const ctx: ProcessingContext = invocation.draft
    ? { ...host.ctx, draft: true, callModel: forbidden('callModel') }
    : host.ctx;
  const produced = definition.outputsSchema.parse(
    invocation.draft && !definition.draftsItself
      ? await standInFor(definition, { inputs, params, ctx })
      : await definition.processing({ inputs, params, ctx }),
  ) as Record<string, string | number | CharacterValue | undefined>;

  const outputs: Outputs = {};
  for (const [name, port] of Object.entries(definition.outputs)) {
    const value = produced[name];
    if (value === undefined) continue;
    if (port.kind === 'character') {
      // Characters are only ever passed on as they came in.
      outputs[name] = byHash.get((value as CharacterValue).hash)!;
    } else if (port.kind === 'number') {
      outputs[name] = { kind: 'number', hash: scalarHash(value as number), value: value as number };
    } else if (port.kind === 'string') {
      outputs[name] = { kind: 'string', hash: scalarHash(value as string), value: value as string };
    } else {
      // Returning an input's path forwards the file without copying or uploading it.
      outputs[name] = byPath.get(value as string) ?? (await host.store(value as string, port.kind));
    }
  }
  return outputs;
}

const forbidden = (name: string) => () => {
  throw new Error(`ctx.${name}() is not available in inline nodes`);
};
const inlineHost: ExecutionHost = {
  pathOf: (artifact) => `s3://${artifact.s3Key}`,
  store: forbidden('tempFile'),
  ctx: {
    signal: new AbortController().signal,
    ffmpeg: forbidden('ffmpeg'),
    ffprobe: forbidden('ffprobe'),
    tempFile: forbidden('tempFile'),
    writeText: forbidden('writeText'),
    callModel: forbidden('callModel'),
    download: forbidden('download'),
    renderProject: forbidden('renderProject'),
    ml: forbidden('ml'),
    readText: forbidden('readText'),
    librarySound: forbidden('librarySound'),
    libraryClip: forbidden('libraryClip'),
    speak: forbidden('speak'),
    reportProgress: () => {},
  },
};
/** For `runtime: 'inline'` nodes: no files, no queue, evaluated wherever the caller is. */
export const executeInline = (invocation: Invocation) => execute(invocation, inlineHost);
