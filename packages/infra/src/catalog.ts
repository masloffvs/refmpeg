import { NodeError } from '@remppeg/node-sdk';
import {
  defineModel, falSource, isModelType, readModel, registry, replicateSource,
  type CatalogProvider, type ModelManifest, type ModelSource,
} from '@remppeg/nodes';
import type { CatalogModelDTO } from '@remppeg/protocol';
import { asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from './db.ts';
import { directFetch, fetchFor, NoKeyError, withKey } from './keystore.ts';
import { keyErrorFrom, refusalText } from './providers.ts';
import type { Fetch } from './proxy.ts';
import { keyAccounts, models } from './schema.ts';

const LABEL = { fal: 'fal.ai', replicate: 'Replicate' } as const;

/** Asks the catalogue with a key of any account of the provider, through the proxy of that account. */
async function ask(provider: CatalogProvider, url: string): Promise<any> {
  const get = async (fetch: Fetch, headers: Record<string, string>) => {
    const response = await fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(20_000) }).catch((error) => {
      throw error instanceof NodeError ? error : new NodeError(`Каталог ${LABEL[provider]} не отвечает`);
    });
    const body = await response.text();
    if (response.ok) return JSON.parse(body);
    const refused = headers.authorization ? keyErrorFrom(response.status, body, response.headers.get('retry-after')) : null;
    if (refused) throw refused;
    if (response.status === 404) throw new NodeError(`На ${LABEL[provider]} нет такой модели`);
    if (response.status === 429) throw new NodeError(`${LABEL[provider]} просит подождать: слишком много запросов. С ключом лимит выше`);
    throw new NodeError(`Каталог ${LABEL[provider]}: ${refusalText(response.status, body)}`);
  };
  const [account] = await db
    .select()
    .from(keyAccounts)
    .where(eq(keyAccounts.provider, provider))
    .orderBy(asc(keyAccounts.createdAt))
    .limit(1);
  // The catalogue of fal is open to everybody, the one of Replicate is not.
  if (!account) {
    if (provider === 'fal') return get(directFetch, {});
    throw new NodeError('Каталог Replicate открывается только с ключом: добавьте его на странице «Ключи»');
  }
  const scheme = provider === 'fal' ? 'Key' : 'Bearer';
  try {
    return await withKey(account.id, ({ key, fetch }) => get(fetch, { authorization: `${scheme} ${key}` }));
  } catch (error) {
    if (provider !== 'fal' || !(error instanceof NoKeyError)) throw error;
    return get(await fetchFor(account), {});
  }
}

const text = (value: unknown) => (typeof value === 'string' ? value : '');

export async function searchModels(provider: CatalogProvider, query: string): Promise<CatalogModelDTO[]> {
  if (provider === 'fal') {
    const search = new URLSearchParams({ limit: '30', status: 'active', ...(query ? { q: query } : {}) });
    const { models: found } = await ask('fal', `https://api.fal.ai/v1/models?${search}`);
    return (found as any[]).map(({ endpoint_id, metadata }) => ({
      provider,
      model: endpoint_id,
      title: text(metadata?.display_name) || endpoint_id,
      description: text(metadata?.description),
      category: text(metadata?.category),
      imageUrl: metadata?.thumbnail_url ?? null,
    }));
  }
  const toCard = (model: any, category = ''): CatalogModelDTO => ({
    provider,
    model: `${model.owner}/${model.name}`,
    title: text(model.name),
    description: text(model.description),
    category,
    imageUrl: model.cover_image_url ?? null,
  });
  if (query) {
    const { models: found } = await ask('replicate', `https://api.replicate.com/v1/search?${new URLSearchParams({ query, limit: '30' })}`);
    return (found as any[]).map(({ model, metadata }) => toCard(model, text(metadata?.tags?.[0])));
  }
  const { models: official } = await ask('replicate', 'https://api.replicate.com/v1/collections/official');
  return (official as any[]).slice(0, 60).map((model) => toCard(model));
}

async function describe(provider: CatalogProvider, model: string): Promise<ModelManifest> {
  let source: ModelSource | null;
  if (provider === 'fal') {
    const search = new URLSearchParams({ endpoint_id: model, expand: 'openapi-3.0' });
    const { models: found } = await ask('fal', `https://api.fal.ai/v1/models?${search}`);
    if (!found?.[0]) throw new NodeError('На fal.ai нет такой модели');
    source = falSource(found[0]);
  } else {
    source = replicateSource(await ask('replicate', `https://api.replicate.com/v1/models/${model}`));
  }
  if (!source) throw new NodeError('У этой модели нет описания входов и выходов: запустить её нодой нельзя');
  return readModel(source);
}

/** Reads the model's schema, turns it into a node and remembers it for every project. */
export async function addModel(provider: CatalogProvider, model: string): Promise<ModelManifest> {
  const manifest = await describe(provider, model);
  // Throws here, not in every editor, if the description cannot be a node.
  registry.add(defineModel(manifest));
  await db
    .insert(models)
    .values({ type: manifest.type, manifest })
    .onConflictDoUpdate({ target: models.type, set: { manifest, updatedAt: new Date() } });
  return manifest;
}

export const listModels = async (): Promise<ModelManifest[]> =>
  (await db.select().from(models).orderBy(desc(models.updatedAt))).map((row) => row.manifest);

/** Makes `registry` know the models among these node types. Another process may have added them. */
export async function loadModels(types: Iterable<string>): Promise<void> {
  const wanted = [...new Set(types)].filter(isModelType);
  if (wanted.length === 0) return;
  const rows = await db.select().from(models).where(inArray(models.type, wanted));
  for (const { manifest } of rows) registry.add(defineModel(manifest));
}
