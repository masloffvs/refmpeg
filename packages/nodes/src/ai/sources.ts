import type { ModelSource, Schema, Schemas } from './schema.ts';

type Json = Record<string, any>;

/** fal wraps every model into an OpenAPI document of its queue. */
export function falSource(entry: Json): ModelSource | null {
  const { endpoint_id: model, metadata = {}, openapi } = entry;
  const schemas: Schemas = openapi?.components?.schemas ?? {};
  const paths = Object.entries((openapi?.paths ?? {}) as Record<string, Json>);
  const json = (body: Json | undefined) => body?.content?.['application/json']?.schema as Schema | undefined;
  const input = paths.map(([, path]) => json(path.post?.requestBody)).find(Boolean);
  const output = paths
    .filter(([path]) => !/\/(status|cancel)$/.test(path))
    .map(([, path]) => json(path.get?.responses?.['200']))
    .find(Boolean);
  if (!model || !input || !output) return null;
  return {
    provider: 'fal',
    model,
    version: null,
    title: metadata.display_name || model,
    description: metadata.description ?? '',
    about: `${metadata.category ?? ''} ${(metadata.tags ?? []).join(' ')}`,
    input,
    output,
    schemas,
  };
}

/** Replicate describes a model by the OpenAPI document of its container. */
export function replicateSource(entry: Json): ModelSource | null {
  const schemas: Schemas = entry.latest_version?.openapi_schema?.components?.schemas ?? {};
  if (!entry.owner || !entry.name || !schemas.Input) return null;
  return {
    provider: 'replicate',
    model: `${entry.owner}/${entry.name}`,
    version: entry.is_official ? null : (entry.latest_version.id ?? null),
    title: entry.name,
    description: entry.description ?? '',
    about: '',
    input: schemas.Input,
    output: schemas.Output ?? {},
    schemas,
    exampleOutput: entry.default_example?.output ?? undefined,
  };
}
